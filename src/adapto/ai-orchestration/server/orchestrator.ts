// ============================================================
// Motor server-side de Orquestração Multi-Agente, Roteamento e Fallback.
//
// Compartilha `runOrchestratedTurn` entre:
//   - Webhook WhatsApp (`dispatchInboundToAiOrchestrator`)
//   - Playground multi-agente (`/api/adapto/ai/orchestration/playground`)
//
// Quando `adapto_ai_routing_settings.is_enabled` for `false` (ou ausente),
// `dispatchInboundToAiOrchestrator` retorna `false` imediatamente para que
// o motor legado `dispatchInboundToAiReply` execute normalmente.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { loadAiConfig } from '@/lib/ai/config';
import { buildConversationContext } from '@/lib/ai/context';
import { generateReply } from '@/lib/ai/generate';
import { buildSystemPrompt } from '@/lib/ai/defaults';
import { logAiUsage } from '@/lib/ai/usage';
import { latestUserMessage } from '@/lib/ai/query';
import type { AiConfig, ChatMessage, GenerateResult } from '@/lib/ai/types';
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send';
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api';
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write';
import { recordSystemError } from '@/adapto/system-errors/server';
import { retrieveScopedKnowledge } from './knowledge-scoped';
import {
  DEFAULT_ROUTING_SETTINGS,
  appendRoutingHistory,
  buildDecisionFromRule,
  buildOrchestratedHandoffSummary,
  buildRouterSystemPrompt,
  buildSpecialistSystemPrompt,
  evaluateDeterministicRules,
  parseRouterDecision,
  parseSpecialistOutput,
  resolveHandoffTarget,
  resolveNoMatchFallback,
  sortRulesByPriority,
  uniqueIds,
} from '../rules';
import type {
  AiConversationState,
  AiRoutingRule,
  AiRoutingSettings,
  AiSpecialistAgent,
  OrchestratedTurnResult,
  RoutingDecision,
  RoutingEvent,
  RoutingEventKind,
} from '../types';

export interface LoadedOrchestrationData {
  settings: AiRoutingSettings;
  agents: AiSpecialistAgent[];
  rules: AiRoutingRule[];
}

export async function loadOrchestrationData(
  db: SupabaseClient,
  accountId: string,
): Promise<LoadedOrchestrationData> {
  const [settingsRes, agentsRes, rulesRes] = await Promise.all([
    db
      .from('adapto_ai_routing_settings')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle(),
    db
      .from('adapto_ai_agents')
      .select('*')
      .eq('account_id', accountId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    db
      .from('adapto_ai_routing_rules')
      .select('*')
      .eq('account_id', accountId)
      .order('priority', { ascending: true })
      .order('created_at', { ascending: true }),
  ]);

  const settings: AiRoutingSettings = settingsRes.data
    ? ({ ...DEFAULT_ROUTING_SETTINGS, ...settingsRes.data } as AiRoutingSettings)
    : { ...DEFAULT_ROUTING_SETTINGS };

  const agents = ((agentsRes.data ?? []) as AiSpecialistAgent[]).map((a) => ({
    ...a,
    kb_document_ids: Array.isArray(a.kb_document_ids) ? a.kb_document_ids : [],
    apply_tag_ids: Array.isArray(a.apply_tag_ids) ? a.apply_tag_ids : [],
  }));

  const rules = ((rulesRes.data ?? []) as AiRoutingRule[]).map((r) => ({
    ...r,
    keywords: Array.isArray(r.keywords) ? r.keywords : [],
    required_tag_ids: Array.isArray(r.required_tag_ids) ? r.required_tag_ids : [],
    apply_tag_ids: Array.isArray(r.apply_tag_ids) ? r.apply_tag_ids : [],
  }));

  return { settings, agents, rules };
}

interface GenerateWithFallbackResult {
  result: GenerateResult;
  modelUsed: string;
  usedFallbackModel: boolean;
}

async function generateWithModelFallback(args: {
  db: SupabaseClient;
  accountId: string;
  conversationId: string | null;
  config: AiConfig;
  primaryModel: string;
  fallbackModel: string | null;
  systemPrompt: string;
  messages: ChatMessage[];
  logUsage: boolean;
}): Promise<GenerateWithFallbackResult> {
  const {
    db,
    accountId,
    conversationId,
    config,
    primaryModel,
    fallbackModel,
    systemPrompt,
    messages,
    logUsage,
  } = args;

  const tryCall = async (model: string): Promise<GenerateResult> => {
    const res = await generateReply({
      config: { ...config, model },
      systemPrompt,
      messages,
    });
    if (logUsage) {
      void logAiUsage(db, {
        accountId,
        conversationId,
        mode: 'auto_reply',
        provider: config.provider,
        model,
        usage: res.usage,
      });
    }
    return res;
  };

  try {
    const result = await tryCall(primaryModel);
    return { result, modelUsed: primaryModel, usedFallbackModel: false };
  } catch (primaryErr) {
    const secondary = fallbackModel?.trim() || null;
    if (!secondary || secondary === primaryModel) {
      throw primaryErr;
    }
    console.warn(
      `[ai orchestration] primary model "${primaryModel}" failed — retrying with fallback model "${secondary}":`,
      primaryErr,
    );
    const result = await tryCall(secondary);
    return { result, modelUsed: secondary, usedFallbackModel: true };
  }
}

export interface RunOrchestratedTurnArgs {
  db: SupabaseClient;
  accountId: string;
  conversationId: string | null;
  config: AiConfig;
  data: LoadedOrchestrationData;
  messages: ChatMessage[];
  activeAgentId: string | null;
  contactTagIds: string[];
  replyCount: number;
  /** Em modo dryRun (Playground), não grava usage log no banco. */
  dryRun?: boolean;
}

/**
 * Executa um turno completo de roteamento + geração especialista + transferência
 * (até 1 salto) + fallbacks 1, 2 e 4 (com modelo reserva).
 */
export async function runOrchestratedTurn(
  args: RunOrchestratedTurnArgs,
): Promise<OrchestratedTurnResult> {
  const {
    db,
    accountId,
    conversationId,
    config,
    data,
    messages,
    activeAgentId,
    contactTagIds,
    replyCount,
    dryRun = false,
  } = args;

  const { settings, agents, rules } = data;
  const nowIso = () => new Date().toISOString();
  const events: RoutingEvent[] = [];

  const activeAgents = agents.filter((a) => a.is_active);
  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const agentsBySlug = new Map(
    activeAgents.map((a) => [a.slug.toLowerCase(), a]),
  );

  const currentActiveAgent =
    activeAgentId && agentsById.get(activeAgentId)?.is_active
      ? agentsById.get(activeAgentId)!
      : null;

  const latestMessage = latestUserMessage(messages);

  // ── Passo A: Regras determinísticas (Tag / Palavras-chave) — 0 tokens ──
  let decision: RoutingDecision | null = evaluateDeterministicRules({
    rules,
    agentsById,
    messageText: latestMessage,
    contactTagIds,
    hasActiveAgent: Boolean(currentActiveAgent),
  });

  // ── Passo B: Stickiness (manter agente especialista já atribuído) ──
  if (
    !decision &&
    currentActiveAgent &&
    settings.sticky_agent &&
    !settings.re_evaluate_intent_every_turn
  ) {
    decision = {
      kind: 'ai_agent',
      agent: currentActiveAgent,
      source: 'sticky_kept',
      reason: `Mantido no agente ativo "${currentActiveAgent.name}"`,
      applyTagIds: [],
    };
  }

  // ── Passo C: Classificador de Intenção IA (somente quando necessário) ──
  if (!decision) {
    const intentRules = sortRulesByPriority(rules).filter(
      (r) =>
        r.is_active &&
        r.match_type === 'intent' &&
        (!currentActiveAgent || r.override_active_agent),
    );
    const describedAgents = activeAgents.filter(
      (a) => a.description.trim().length > 0,
    );

    const shouldRunClassifier =
      intentRules.length > 0 || describedAgents.length > 1;

    if (shouldRunClassifier) {
      try {
        const routerPrompt = buildRouterSystemPrompt({
          intentRules,
          agents: activeAgents,
          activeAgent: currentActiveAgent,
        });
        const routerModel = settings.router_model_override?.trim() || config.model;
        const routerMessages = messages.slice(-6);

        const routerGen = await generateReply({
          config: { ...config, model: routerModel },
          systemPrompt: routerPrompt,
          messages: routerMessages,
        });

        if (!dryRun) {
          void logAiUsage(db, {
            accountId,
            conversationId,
            mode: 'auto_reply',
            provider: config.provider,
            model: routerModel,
            usage: routerGen.usage,
          });
        }

        const validRuleIds = new Set(intentRules.map((r) => r.id));
        const validAgentIds = new Set(describedAgents.map((a) => a.id));
        const choice = parseRouterDecision(
          routerGen.text,
          validRuleIds,
          validAgentIds,
        );

        if (choice.matchType === 'rule' && choice.id) {
          const matchedRule = intentRules.find((r) => r.id === choice.id);
          if (matchedRule) {
            decision = buildDecisionFromRule({
              rule: matchedRule,
              agentsById,
              source: 'rule_intent',
              reason: choice.reason,
            });
          }
        } else if (choice.matchType === 'agent' && choice.id) {
          const matchedAgent = agentsById.get(choice.id);
          if (matchedAgent && matchedAgent.is_active) {
            decision = {
              kind: 'ai_agent',
              agent: matchedAgent,
              source: 'agent_intent',
              reason: choice.reason,
              applyTagIds: uniqueIds(matchedAgent.apply_tag_ids),
            };
          }
        }
      } catch (routerErr) {
        console.warn(
          '[ai orchestration] intent router failed, continuing to fallback:',
          routerErr,
        );
      }
    }
  }

  // Se havia agente ativo em modo re-evaluate e nenhuma intenção nova superou, mantém o atual.
  if (!decision && currentActiveAgent && settings.sticky_agent) {
    decision = {
      kind: 'ai_agent',
      agent: currentActiveAgent,
      source: 'sticky_kept',
      reason: `Mantido no agente ativo "${currentActiveAgent.name}"`,
      applyTagIds: [],
    };
  }

  // ── Passo D: Fallback 1 (sem correspondência) ──
  if (!decision) {
    decision = resolveNoMatchFallback({
      settings,
      agents: activeAgents,
      globalHandoffAgentId: config.handoffAgentId,
    });
  }

  // ── Caso 1: Regra ou Fallback direcionou direto para Humano / Fila ──
  if (decision.kind === 'human_handoff') {
    const resolved = resolveHandoffTarget({
      agent: currentActiveAgent,
      settings,
      globalHandoffAgentId: config.handoffAgentId,
      overrideHumanAgentId: decision.humanAgentId,
      overrideMessage: decision.handoffMessage,
    });
    const summary = buildOrchestratedHandoffSummary({
      agentName: currentActiveAgent?.name ?? null,
      ruleName: decision.rule?.name ?? null,
      reason: decision.reason,
      messages,
      replyCount,
    });

    events.push({
      at: nowIso(),
      kind: decision.source,
      ruleId: decision.rule?.id ?? null,
      ruleName: decision.rule?.name ?? null,
      humanAgentId: resolved.humanAgentId,
      reason: decision.reason,
      appliedTagIds: decision.applyTagIds,
    });

    return {
      reply: resolved.customerMessage ?? '',
      handoff: true,
      activeAgentId: currentActiveAgent?.id ?? null,
      activeAgentName: currentActiveAgent?.name ?? null,
      handoffTargetHumanId: resolved.humanAgentId,
      handoffSummary: summary,
      appliedTagIds: decision.applyTagIds,
      trace: {
        source: decision.source,
        ruleId: decision.rule?.id ?? null,
        ruleName: decision.rule?.name ?? null,
        agentId: null,
        agentName: null,
        agentSlug: null,
        transferredFromAgentName: null,
        modelUsed: null,
        usedFallbackModel: false,
        appliedTagIds: decision.applyTagIds,
        handoff: true,
        handoffTargetHumanId: resolved.humanAgentId,
        handoffMessageSent: resolved.customerMessage,
        reason: decision.reason,
      },
      events,
    };
  }

  // ── Caso 2: Fallback para Prompt Global Legado (aba Configuração) ──
  if (decision.kind === 'legacy_prompt') {
    const knowledge = await retrieveScopedKnowledge(
      db,
      accountId,
      config,
      latestMessage,
      'all',
      [],
    );
    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    });
    const gen = await generateWithModelFallback({
      db,
      accountId,
      conversationId,
      config,
      primaryModel: config.model,
      fallbackModel: settings.fallback_model,
      systemPrompt,
      messages,
      logUsage: !dryRun,
    });

    const isHandoff = gen.result.handoff || !gen.result.text;
    const resolvedHandoff = isHandoff
      ? resolveHandoffTarget({
          agent: null,
          settings,
          globalHandoffAgentId: config.handoffAgentId,
        })
      : null;

    events.push({
      at: nowIso(),
      kind: 'fallback_legacy_prompt',
      reason: decision.reason,
      usedFallbackModel: gen.usedFallbackModel,
    });

    return {
      reply: isHandoff
        ? resolvedHandoff?.customerMessage ?? ''
        : gen.result.text,
      handoff: isHandoff,
      activeAgentId: null,
      activeAgentName: null,
      handoffTargetHumanId: resolvedHandoff?.humanAgentId ?? null,
      handoffSummary: isHandoff
        ? buildOrchestratedHandoffSummary({
            agentName: null,
            reason: 'Prompt global solicitou transferência',
            messages,
            replyCount,
          })
        : null,
      appliedTagIds: [],
      trace: {
        source: 'fallback_legacy_prompt',
        ruleId: null,
        ruleName: null,
        agentId: null,
        agentName: null,
        agentSlug: null,
        transferredFromAgentName: null,
        modelUsed: gen.modelUsed,
        usedFallbackModel: gen.usedFallbackModel,
        appliedTagIds: [],
        handoff: isHandoff,
        handoffTargetHumanId: resolvedHandoff?.humanAgentId ?? null,
        handoffMessageSent: resolvedHandoff?.customerMessage ?? null,
        reason: decision.reason,
      },
      events,
    };
  }

  // ── Caso 3: Agente Especialista de IA (com até 1 transferência entre agentes) ──
  let chosenAgent = decision.agent;
  let appliedTagIds = [...decision.applyTagIds];
  let transferredFromAgentName: string | null = null;
  const matchedRule = decision.rule ?? null;
  let finalSource: RoutingEventKind = decision.source;
  let finalReason = decision.reason;

  events.push({
    at: nowIso(),
    kind: decision.source,
    ruleId: matchedRule?.id ?? null,
    ruleName: matchedRule?.name ?? null,
    fromAgentId: currentActiveAgent?.id ?? null,
    fromAgentName: currentActiveAgent?.name ?? null,
    toAgentId: chosenAgent.id,
    toAgentName: chosenAgent.name,
    reason: decision.reason,
    appliedTagIds,
  });

  const runSpecialist = async (
    agent: AiSpecialistAgent,
    allowTransfer: boolean,
  ) => {
    const knowledge = await retrieveScopedKnowledge(
      db,
      accountId,
      config,
      latestMessage,
      agent.kb_mode,
      agent.kb_document_ids,
    );
    const systemPrompt = buildSpecialistSystemPrompt({
      agent,
      globalPrompt: config.systemPrompt,
      peerAgents: activeAgents,
      knowledge,
      allowTransfer,
    });
    const primaryModel = agent.model_override?.trim() || config.model;
    const gen = await generateWithModelFallback({
      db,
      accountId,
      conversationId,
      config,
      primaryModel,
      fallbackModel: settings.fallback_model,
      systemPrompt,
      messages,
      logUsage: !dryRun,
    });

    const allowedPeerSlugs = new Set(
      allowTransfer && agent.can_transfer_to_agents
        ? activeAgents
            .filter((p) => p.id !== agent.id)
            .map((p) => p.slug.toLowerCase())
        : [],
    );

    const parsed = parseSpecialistOutput(gen.result.text, allowedPeerSlugs);
    const handoff = parsed.transferToSlug
      ? false
      : gen.result.handoff || parsed.handoff || !parsed.text;

    return {
      text: parsed.text,
      handoff,
      transferToSlug: parsed.transferToSlug,
      modelUsed: gen.modelUsed,
      usedFallbackModel: gen.usedFallbackModel,
    };
  };

  let execution = await runSpecialist(chosenAgent, true);

  // Salto único (máx. 1 transferência agente → agente no mesmo turno)
  if (execution.transferToSlug) {
    const targetSpecialist = agentsBySlug.get(execution.transferToSlug);
    if (targetSpecialist && targetSpecialist.id !== chosenAgent.id) {
      transferredFromAgentName = chosenAgent.name;
      const previousAgent = chosenAgent;
      chosenAgent = targetSpecialist;
      appliedTagIds = uniqueIds(appliedTagIds, targetSpecialist.apply_tag_ids);
      finalSource = 'agent_transfer';
      finalReason = `Transferido de "${previousAgent.name}" para "${targetSpecialist.name}"`;

      events.push({
        at: nowIso(),
        kind: 'agent_transfer',
        fromAgentId: previousAgent.id,
        fromAgentName: previousAgent.name,
        toAgentId: targetSpecialist.id,
        toAgentName: targetSpecialist.name,
        reason: finalReason,
        appliedTagIds: targetSpecialist.apply_tag_ids,
      });

      execution = await runSpecialist(targetSpecialist, false);
    }
  }

  // Fallback 2: Handoff para humano solicitado pelo especialista
  if (execution.handoff) {
    const resolved = resolveHandoffTarget({
      agent: chosenAgent,
      settings,
      globalHandoffAgentId: config.handoffAgentId,
    });
    const summary = buildOrchestratedHandoffSummary({
      agentName: chosenAgent.name,
      ruleName: matchedRule?.name ?? null,
      reason: 'Especialista solicitou atendimento humano',
      messages,
      replyCount,
    });

    events.push({
      at: nowIso(),
      kind: 'fallback_handoff',
      fromAgentId: chosenAgent.id,
      fromAgentName: chosenAgent.name,
      humanAgentId: resolved.humanAgentId,
      reason: 'Especialista solicitou transferência humana',
      usedFallbackModel: execution.usedFallbackModel,
    });

    return {
      reply: resolved.customerMessage ?? '',
      handoff: true,
      activeAgentId: chosenAgent.id,
      activeAgentName: chosenAgent.name,
      handoffTargetHumanId: resolved.humanAgentId,
      handoffSummary: summary,
      appliedTagIds,
      trace: {
        source: finalSource,
        ruleId: matchedRule?.id ?? null,
        ruleName: matchedRule?.name ?? null,
        agentId: chosenAgent.id,
        agentName: chosenAgent.name,
        agentSlug: chosenAgent.slug,
        transferredFromAgentName,
        modelUsed: execution.modelUsed,
        usedFallbackModel: execution.usedFallbackModel,
        appliedTagIds,
        handoff: true,
        handoffTargetHumanId: resolved.humanAgentId,
        handoffMessageSent: resolved.customerMessage,
        reason: finalReason,
      },
      events,
    };
  }

  return {
    reply: execution.text,
    handoff: false,
    activeAgentId: chosenAgent.id,
    activeAgentName: chosenAgent.name,
    handoffTargetHumanId: null,
    handoffSummary: null,
    appliedTagIds,
    trace: {
      source: finalSource,
      ruleId: matchedRule?.id ?? null,
      ruleName: matchedRule?.name ?? null,
      agentId: chosenAgent.id,
      agentName: chosenAgent.name,
      agentSlug: chosenAgent.slug,
      transferredFromAgentName,
      modelUsed: execution.modelUsed,
      usedFallbackModel: execution.usedFallbackModel,
      appliedTagIds,
      handoff: false,
      handoffTargetHumanId: null,
      handoffMessageSent: null,
      reason: finalReason,
    },
    events,
  };
}

export interface DispatchOrchestratorArgs {
  accountId: string;
  conversationId: string;
  contactId: string;
  configOwnerUserId: string;
  inboundMessageId?: string;
}

/**
 * Ponto de entrada chamado pelo webhook do WhatsApp antes de `dispatchInboundToAiReply`.
 *
 * Retorna `true` se a orquestração multi-agente está ativada e assumiu o processamento
 * desta mensagem (mesmo em caso de skip por gate/fallback); retorna `false` se a
 * orquestração está desligada, permitindo que o motor legado execute intacto.
 */
export async function dispatchInboundToAiOrchestrator(
  args: DispatchOrchestratorArgs,
): Promise<boolean> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
  } = args;

  try {
    const db = supabaseAdmin();

    // Checagem rápida: só intercepta se a conta ativou Orquestração Multi-Agente.
    const { data: settingsRow } = await db
      .from('adapto_ai_routing_settings')
      .select('is_enabled')
      .eq('account_id', accountId)
      .maybeSingle();

    if (!settingsRow?.is_enabled) return false;

    const config = await loadAiConfig(db, accountId);
    if (!config || !config.autoReplyEnabled) return true;

    // Respeita a mesma prioridade do upstream: automações determinísticas vencem a IA.
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1);
    if (autoResponders && autoResponders.length > 0) return true;

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle();
    if (convErr || !conv) return true;
    if (conv.assigned_agent_id) return true;
    if (conv.ai_autoreply_disabled) return true;

    const [orchestration, convStateRes, contactTagsRes, messages] =
      await Promise.all([
        loadOrchestrationData(db, accountId),
        db
          .from('adapto_ai_conversation_state')
          .select('*')
          .eq('conversation_id', conversationId)
          .maybeSingle(),
        db
          .from('contact_tags')
          .select('tag_id')
          .eq('contact_id', contactId),
        buildConversationContext(db, conversationId, undefined, {
          accountId,
        }),
      ]);

    if (messages.length === 0) return true;

    const convState = (convStateRes.data ?? null) as AiConversationState | null;
    const contactTagIds = ((contactTagsRes.data ?? []) as { tag_id: string }[]).map(
      (r) => r.tag_id,
    );

    const activeAgent = convState?.active_agent_id
      ? orchestration.agents.find(
          (a) => a.id === convState.active_agent_id && a.is_active,
        ) ?? null
      : null;

    const effectiveMaxReplies =
      activeAgent?.max_replies ?? config.autoReplyMaxPerConversation;
    const replyCount = conv.ai_reply_count ?? 0;

    // ── Fallback 3: Limite de respostas atingido ──
    if (replyCount >= effectiveMaxReplies) {
      if (
        orchestration.settings.on_limit_reached_action === 'handoff_with_message'
      ) {
        const resolved = resolveHandoffTarget({
          agent: activeAgent,
          settings: orchestration.settings,
          globalHandoffAgentId: config.handoffAgentId,
          overrideMessage:
            orchestration.settings.limit_reached_message?.trim() ||
            orchestration.settings.handoff_fallback_message?.trim() ||
            null,
        });

        const summary = buildOrchestratedHandoffSummary({
          agentName: activeAgent?.name ?? null,
          reason: `Limite de ${effectiveMaxReplies} respostas atingido`,
          messages,
          replyCount,
        });

        if (
          resolved.customerMessage &&
          !(
            inboundMessageId &&
            (await hasNewerInbound(db, conversationId, inboundMessageId))
          )
        ) {
          await engineSendText({
            accountId,
            userId: configOwnerUserId,
            conversationId,
            contactId,
            text: resolved.customerMessage,
            aiGenerated: true,
          });
        }

        await persistHandoff(db, conversationId, summary, resolved.humanAgentId);
        await persistConversationState(db, {
          accountId,
          conversationId,
          existing: convState,
          activeAgentId: activeAgent?.id ?? null,
          lastRuleId: convState?.last_rule_id ?? null,
          lastRouteReason: `Limite de ${effectiveMaxReplies} respostas atingido`,
          newEvents: [
            {
              at: new Date().toISOString(),
              kind: 'limit_reached',
              fromAgentId: activeAgent?.id ?? null,
              fromAgentName: activeAgent?.name ?? null,
              humanAgentId: resolved.humanAgentId,
              reason: `Limite de ${effectiveMaxReplies} respostas atingido`,
            },
          ],
        });
      }
      return true;
    }

    // Throttle por conta (espelha auto-reply.ts)
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    );
    if (!acctLimit.success) {
      console.warn(
        `[ai orchestration] account ${accountId} hit the per-account rate limit — skipping.`,
      );
      return true;
    }

    if (inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId);
    }

    let turnResult: OrchestratedTurnResult;
    try {
      turnResult = await runOrchestratedTurn({
        db,
        accountId,
        conversationId,
        config,
        data: orchestration,
        messages,
        activeAgentId: convState?.active_agent_id ?? null,
        contactTagIds,
        replyCount,
        dryRun: false,
      });
    } catch (aiErr) {
      // ── Fallback 4: Erro no provedor de IA (após eventual retry em fallback_model) ──
      console.error('[ai orchestration] LLM execution failed:', aiErr);
      const errMessage =
        aiErr instanceof Error ? aiErr.message : 'Erro desconhecido no provedor de IA';

      void recordSystemError(db, {
        accountId,
        source: 'ai_orchestration',
        category: 'webhook_processing',
        severity: 'error',
        eventType: 'ai_orchestrator_reply',
        messagePreview: latestUserMessage(messages),
        errorCode:
          typeof (aiErr as { code?: unknown })?.code === 'string'
            ? ((aiErr as { code: string }).code)
            : 'ai_provider_error',
        errorMessage: errMessage,
        diagnostics: {
          conversationId,
          activeAgentId: activeAgent?.id ?? null,
          fallbackModel: orchestration.settings.fallback_model,
        },
      }).catch(() => undefined);

      if (orchestration.settings.on_error_action === 'handoff_with_message') {
        const resolved = resolveHandoffTarget({
          agent: activeAgent,
          settings: orchestration.settings,
          globalHandoffAgentId: config.handoffAgentId,
          overrideMessage:
            orchestration.settings.error_fallback_message?.trim() ||
            orchestration.settings.handoff_fallback_message?.trim() ||
            null,
        });
        const summary = buildOrchestratedHandoffSummary({
          agentName: activeAgent?.name ?? null,
          reason: `Falha temporária na IA (${errMessage.slice(0, 80)})`,
          messages,
          replyCount,
        });

        if (
          resolved.customerMessage &&
          !(
            inboundMessageId &&
            (await hasNewerInbound(db, conversationId, inboundMessageId))
          )
        ) {
          await engineSendText({
            accountId,
            userId: configOwnerUserId,
            conversationId,
            contactId,
            text: resolved.customerMessage,
            aiGenerated: true,
          });
        }

        await persistHandoff(db, conversationId, summary, resolved.humanAgentId);
        await persistConversationState(db, {
          accountId,
          conversationId,
          existing: convState,
          activeAgentId: activeAgent?.id ?? null,
          lastRuleId: convState?.last_rule_id ?? null,
          lastRouteReason: 'Erro no provedor de IA — fallback acionado',
          newEvents: [
            {
              at: new Date().toISOString(),
              kind: 'error_fallback',
              fromAgentId: activeAgent?.id ?? null,
              fromAgentName: activeAgent?.name ?? null,
              humanAgentId: resolved.humanAgentId,
              reason: errMessage.slice(0, 160),
            },
          ],
        });
      }

      return true;
    }

    // Aplica tags de CRM (best-effort)
    if (turnResult.appliedTagIds.length > 0) {
      await Promise.allSettled(
        turnResult.appliedTagIds.map((tagId) =>
          addContactTagIfAbsent(db, { accountId, contactId, tagId }),
        ),
      );
    }

    // Persiste estado de roteamento da conversa
    await persistConversationState(db, {
      accountId,
      conversationId,
      existing: convState,
      activeAgentId: turnResult.activeAgentId,
      lastRuleId: turnResult.trace.ruleId,
      lastRouteReason: turnResult.trace.reason,
      newEvents: turnResult.events,
    });

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return true;
    }

    // Caso de Handoff (regra direta para humano ou [[HANDOFF]] do especialista)
    if (turnResult.handoff) {
      if (turnResult.reply.trim()) {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text: turnResult.reply.trim(),
          aiGenerated: true,
        });
      }
      await persistHandoff(
        db,
        conversationId,
        turnResult.handoffSummary ??
          buildOrchestratedHandoffSummary({
            agentName: turnResult.activeAgentName,
            messages,
            replyCount,
          }),
        turnResult.handoffTargetHumanId,
      );
      return true;
    }

    if (!turnResult.reply.trim()) return true;

    // Reivindicação atômica do slot usando o teto do agente final escolhido
    const finalAgent = turnResult.activeAgentId
      ? orchestration.agents.find((a) => a.id === turnResult.activeAgentId) ?? null
      : null;
    const finalMaxReplies =
      finalAgent?.max_replies ?? config.autoReplyMaxPerConversation;

    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: finalMaxReplies,
      },
    );
    if (claimErr) {
      console.error('[ai orchestration] claim_ai_reply_slot failed:', claimErr);
      return true;
    }
    if (claimed !== true) return true;

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text: turnResult.reply.trim(),
      aiGenerated: true,
    });

    return true;
  } catch (err) {
    console.error('[ai orchestration] dispatch failed:', err);
    return true;
  }
}

async function persistHandoff(
  db: SupabaseClient,
  conversationId: string,
  summary: string,
  humanAgentId: string | null,
): Promise<void> {
  await db
    .from('conversations')
    .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
    .eq('id', conversationId);

  if (humanAgentId) {
    await db
      .from('conversations')
      .update({ assigned_agent_id: humanAgentId })
      .eq('id', conversationId)
      .is('assigned_agent_id', null);
  }
}

async function persistConversationState(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    existing: AiConversationState | null;
    activeAgentId: string | null;
    lastRuleId: string | null;
    lastRouteReason: string | null;
    newEvents: RoutingEvent[];
  },
): Promise<void> {
  try {
    const history = appendRoutingHistory(
      args.existing?.routing_history,
      args.newEvents,
    );
    await db.from('adapto_ai_conversation_state').upsert(
      {
        account_id: args.accountId,
        conversation_id: args.conversationId,
        active_agent_id: args.activeAgentId,
        last_rule_id: args.lastRuleId,
        last_route_reason: args.lastRouteReason,
        routing_history: history,
      },
      { onConflict: 'conversation_id' },
    );
  } catch (err) {
    console.error('[ai orchestration] failed to persist conversation state:', err);
  }
}

async function hasNewerInbound(
  db: SupabaseClient,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1);
  if (error || !data || data.length === 0) return false;
  return data[0].message_id !== inboundMessageId;
}

async function showTypingIndicator(
  db: SupabaseClient,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    );
    await sendTypingIndicator({
      accountId,
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    });
  } catch (err) {
    console.warn('[ai orchestration] typing indicator failed (continuing):', err);
  }
}
