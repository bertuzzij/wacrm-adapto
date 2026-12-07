import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { loadOrchestrationData } from '@/adapto/ai-orchestration/server/orchestrator';
import {
  cleanOptionalText,
  cleanOptionalUuid,
  filterOwnedIds,
  isValidErrorAction,
  isValidLimitAction,
  isValidNoMatchAction,
  verifyAccountMember,
} from '@/adapto/ai-orchestration/server/validate';
import type { AiConfigSummary } from '@/adapto/ai-orchestration/types';

/**
 * GET /api/adapto/ai/orchestration  (viewer+)
 *
 * Retorna settings, agentes especialistas, regras de roteamento, documentos da
 * base de conhecimento, tags da conta e resumo (sem segredos) de `ai_configs`.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer');
    await requireModule(accountId, 'ai_agents');

    const [orchestration, docsRes, tagsRes, aiCfgRes] = await Promise.all([
      loadOrchestrationData(supabase, accountId),
      supabase
        .from('ai_knowledge_documents')
        .select('id, title, updated_at')
        .eq('account_id', accountId)
        .order('updated_at', { ascending: false }),
      supabase
        .from('tags')
        .select('id, user_id, name, color, created_at')
        .eq('account_id', accountId)
        .order('name', { ascending: true }),
      supabase
        .from('ai_configs')
        .select(
          'provider, model, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id',
        )
        .eq('account_id', accountId)
        .maybeSingle(),
    ]);

    const cfgRow = aiCfgRes.data;
    const aiConfig: AiConfigSummary = cfgRow
      ? {
          configured: true,
          provider: cfgRow.provider,
          model: cfgRow.model,
          isActive: Boolean(cfgRow.is_active),
          autoReplyEnabled: Boolean(cfgRow.auto_reply_enabled),
          autoReplyMaxPerConversation:
            cfgRow.auto_reply_max_per_conversation ?? 3,
          handoffAgentId: cfgRow.handoff_agent_id ?? null,
        }
      : {
          configured: false,
          provider: null,
          model: null,
          isActive: false,
          autoReplyEnabled: false,
          autoReplyMaxPerConversation: 3,
          handoffAgentId: null,
        };

    return NextResponse.json({
      settings: orchestration.settings,
      agents: orchestration.agents,
      rules: orchestration.rules,
      knowledgeDocuments: docsRes.data ?? [],
      tags: tagsRes.data ?? [],
      aiConfig,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * PATCH /api/adapto/ai/orchestration  (admin+)
 *
 * Atualiza `adapto_ai_routing_settings` (interruptor principal, roteador e
 * política de fallback em 4 níveis).
 */
export async function PATCH(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-cfg:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const patch: Record<string, unknown> = { account_id: accountId };

    if (typeof body.is_enabled === 'boolean') {
      patch.is_enabled = body.is_enabled;
    }
    if ('router_model_override' in body) {
      patch.router_model_override = cleanOptionalText(
        body.router_model_override,
        120,
      );
    }
    if (typeof body.sticky_agent === 'boolean') {
      patch.sticky_agent = body.sticky_agent;
    }
    if (typeof body.re_evaluate_intent_every_turn === 'boolean') {
      patch.re_evaluate_intent_every_turn = body.re_evaluate_intent_every_turn;
    }
    if ('no_match_action' in body) {
      if (!isValidNoMatchAction(body.no_match_action)) {
        return NextResponse.json(
          { error: 'Invalid no_match_action' },
          { status: 400 },
        );
      }
      patch.no_match_action = body.no_match_action;
    }
    if ('fallback_ai_agent_id' in body) {
      const candidate = cleanOptionalUuid(body.fallback_ai_agent_id);
      if (candidate) {
        const owned = await filterOwnedIds(
          supabase,
          'adapto_ai_agents',
          accountId,
          [candidate],
        );
        patch.fallback_ai_agent_id = owned[0] ?? null;
      } else {
        patch.fallback_ai_agent_id = null;
      }
    }
    if ('fallback_human_agent_id' in body) {
      const candidate = cleanOptionalUuid(body.fallback_human_agent_id);
      patch.fallback_human_agent_id = await verifyAccountMember(
        supabase,
        accountId,
        candidate,
      );
    }
    if ('handoff_fallback_message' in body) {
      patch.handoff_fallback_message = cleanOptionalText(
        body.handoff_fallback_message,
        1000,
      );
    }
    if ('on_limit_reached_action' in body) {
      if (!isValidLimitAction(body.on_limit_reached_action)) {
        return NextResponse.json(
          { error: 'Invalid on_limit_reached_action' },
          { status: 400 },
        );
      }
      patch.on_limit_reached_action = body.on_limit_reached_action;
    }
    if ('limit_reached_message' in body) {
      patch.limit_reached_message = cleanOptionalText(
        body.limit_reached_message,
        1000,
      );
    }
    if ('on_error_action' in body) {
      if (!isValidErrorAction(body.on_error_action)) {
        return NextResponse.json(
          { error: 'Invalid on_error_action' },
          { status: 400 },
        );
      }
      patch.on_error_action = body.on_error_action;
    }
    if ('error_fallback_message' in body) {
      patch.error_fallback_message = cleanOptionalText(
        body.error_fallback_message,
        1000,
      );
    }
    if ('fallback_model' in body) {
      patch.fallback_model = cleanOptionalText(body.fallback_model, 120);
    }

    const { data, error } = await supabase
      .from('adapto_ai_routing_settings')
      .upsert(patch, { onConflict: 'account_id' })
      .select('*')
      .single();

    if (error) {
      console.error('[ai-orchestration PATCH] upsert error:', error);
      return NextResponse.json(
        { error: 'Failed to save orchestration settings' },
        { status: 500 },
      );
    }

    return NextResponse.json({ settings: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
