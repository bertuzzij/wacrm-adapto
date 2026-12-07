import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AiConfig } from '@/lib/ai/types';
import type { AiRoutingRule, AiRoutingSettings, AiSpecialistAgent } from '../types';
import { DEFAULT_ROUTING_SETTINGS } from '../rules';

const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  buildConversationContext: vi.fn(),
  generateReply: vi.fn(),
  logAiUsage: vi.fn(),
  retrieveScopedKnowledge: vi.fn(),
  engineSendText: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
  sendTypingIndicator: vi.fn(),
  addContactTagIfAbsent: vi.fn(),
  recordSystemError: vi.fn(),
  state: {
    settings: null as AiRoutingSettings | null,
    agents: [] as AiSpecialistAgent[],
    rules: [] as AiRoutingRule[],
    conv: null as Record<string, unknown> | null,
    convState: null as Record<string, unknown> | null,
    contactTags: [] as { tag_id: string }[],
    autoResponders: [] as { id: string }[],
    latestInbound: [] as { message_id: string }[],
    claim: true,
    convUpdates: [] as Record<string, unknown>[],
    stateUpserts: [] as Record<string, unknown>[],
  },
}));

vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }));
vi.mock('@/lib/ai/context', () => ({
  buildConversationContext: h.buildConversationContext,
}));
vi.mock('@/lib/ai/generate', () => ({ generateReply: h.generateReply }));
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: h.logAiUsage }));
vi.mock('./knowledge-scoped', () => ({
  retrieveScopedKnowledge: h.retrieveScopedKnowledge,
}));
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTypingIndicator: h.sendTypingIndicator,
}));
vi.mock('@/lib/contacts/tag-write', () => ({
  addContactTagIfAbsent: h.addContactTagIfAbsent,
}));
vi.mock('@/adapto/system-errors/server', () => ({
  recordSystemError: h.recordSystemError,
}));
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'adapto_ai_routing_settings') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: h.state.settings, error: null }),
            }),
          }),
        };
      }
      if (table === 'adapto_ai_agents') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          then: (res: (v: unknown) => void) =>
            res({ data: h.state.agents, error: null }),
        };
        return chain;
      }
      if (table === 'adapto_ai_routing_rules') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          then: (res: (v: unknown) => void) =>
            res({ data: h.state.rules, error: null }),
        };
        return chain;
      }
      if (table === 'adapto_ai_conversation_state') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: h.state.convState, error: null }),
            }),
          }),
          upsert: (payload: Record<string, unknown>) => {
            h.state.stateUpserts.push(payload);
            return Promise.resolve({ error: null });
          },
        };
      }
      if (table === 'contact_tags') {
        return {
          select: () => ({
            eq: () => Promise.resolve({ data: h.state.contactTags, error: null }),
          }),
        };
      }
      if (table === 'automations') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.autoResponders, error: null }),
        };
        return chain;
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.latestInbound, error: null }),
        };
        return chain;
      }
      // conversations
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: h.state.conv, error: null }),
          }),
        }),
        update: (payload: Record<string, unknown>) => {
          h.state.convUpdates.push(payload);
          const result = Promise.resolve({ error: null });
          const filter = Object.assign(result, { is: () => result });
          return { eq: () => filter };
        },
      };
    },
    rpc: () => Promise.resolve({ data: h.state.claim, error: null }),
  }),
}));

import {
  dispatchInboundToAiOrchestrator,
  runOrchestratedTurn,
} from './orchestrator';

function makeAiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-5.4-mini',
    baseUrl: null,
    apiKey: 'sk-test',
    systemPrompt: 'Empresa Demo',
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 5,
    handoffAgentId: 'human-global',
    embeddingsApiKey: null,
    ...overrides,
  };
}

function makeAgent(overrides: Partial<AiSpecialistAgent> = {}): AiSpecialistAgent {
  return {
    id: 'agent-triage',
    account_id: 'acct-1',
    name: 'Triagem',
    slug: 'triagem',
    description: 'Recepção inicial',
    system_prompt: 'Faça triagem.',
    include_global_context: true,
    model_override: null,
    kb_mode: 'all',
    kb_document_ids: [],
    handoff_agent_id: null,
    handoff_message: null,
    apply_tag_ids: [],
    max_replies: null,
    can_transfer_to_agents: true,
    is_default: true,
    is_active: true,
    sort_order: 0,
    created_by: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRule(overrides: Partial<AiRoutingRule> = {}): AiRoutingRule {
  return {
    id: 'rule-1',
    account_id: 'acct-1',
    name: 'Venda',
    priority: 1,
    is_active: true,
    match_type: 'keyword',
    intent_description: null,
    keywords: ['preço'],
    required_tag_ids: [],
    target_type: 'ai_agent',
    target_ai_agent_id: 'agent-sales',
    target_human_agent_id: null,
    apply_tag_ids: ['tag-lead-quente'],
    handoff_message: null,
    override_active_agent: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const DISPATCH_ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'owner-1',
  inboundMessageId: 'wamid-1',
};

beforeEach(() => {
  vi.clearAllMocks();
  h.state.settings = { ...DEFAULT_ROUTING_SETTINGS, is_enabled: true };
  h.state.agents = [];
  h.state.rules = [];
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
  };
  h.state.convState = null;
  h.state.contactTags = [];
  h.state.autoResponders = [];
  h.state.latestInbound = [{ message_id: 'wamid-1' }];
  h.state.claim = true;
  h.state.convUpdates = [];
  h.state.stateUpserts = [];
  h.loadAiConfig.mockResolvedValue(makeAiConfig());
  h.buildConversationContext.mockResolvedValue([
    { role: 'user', content: 'Qual o preço do plano?' },
  ]);
  h.retrieveScopedKnowledge.mockResolvedValue([]);
  h.loadAccountMetaCredentials.mockResolvedValue({
    phoneNumberId: 'pn-1',
    accessToken: 'tok-1',
  });
  h.sendTypingIndicator.mockResolvedValue(undefined);
  h.engineSendText.mockResolvedValue(undefined);
  h.addContactTagIfAbsent.mockResolvedValue(true);
  h.recordSystemError.mockResolvedValue(undefined);
});

describe('ai-orchestration server engine', () => {
  it('returns false immediately when orchestration is disabled so legacy auto-reply runs', async () => {
    h.state.settings = { ...DEFAULT_ROUTING_SETTINGS, is_enabled: false };
    const handled = await dispatchInboundToAiOrchestrator(DISPATCH_ARGS);
    expect(handled).toBe(false);
    expect(h.generateReply).not.toHaveBeenCalled();
  });

  it('routes deterministically via keyword rule to specialist using model_override and applies CRM tag', async () => {
    const sales = makeAgent({
      id: 'agent-sales',
      name: 'Agente Vendedor',
      slug: 'agente-vendedor',
      model_override: 'gpt-5.4',
      is_default: false,
    });
    h.state.agents = [makeAgent(), sales];
    h.state.rules = [makeRule()];
    h.generateReply.mockResolvedValueOnce({
      text: 'Nosso plano começa em R$ 199/mês!',
      handoff: false,
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
    });

    const handled = await dispatchInboundToAiOrchestrator(DISPATCH_ARGS);

    expect(handled).toBe(true);
    // Only 1 LLM call (zero router LLM tokens because keyword matched!)
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(h.generateReply.mock.calls[0][0].config.model).toBe('gpt-5.4');
    expect(h.addContactTagIfAbsent).toHaveBeenCalledWith(expect.anything(), {
      accountId: 'acct-1',
      contactId: 'contact-1',
      tagId: 'tag-lead-quente',
    });
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Nosso plano começa em R$ 199/mês!',
        aiGenerated: true,
      }),
    );
    expect(h.state.stateUpserts[0]).toMatchObject({
      active_agent_id: 'agent-sales',
      last_rule_id: 'rule-1',
    });
  });

  it('routes directly to a specific human agent with custom handoff message', async () => {
    h.state.agents = [makeAgent()];
    h.state.rules = [
      makeRule({
        id: 'rule-cancel',
        name: 'Cancelamento urgente',
        keywords: ['cancelar'],
        target_type: 'human_agent',
        target_ai_agent_id: null,
        target_human_agent_id: 'human-retention',
        handoff_message: 'Vou te transferir agora para nossa retenção.',
        apply_tag_ids: ['tag-risco'],
      }),
    ];
    h.buildConversationContext.mockResolvedValue([
      { role: 'user', content: 'Quero cancelar minha assinatura' },
    ]);

    const handled = await dispatchInboundToAiOrchestrator(DISPATCH_ARGS);

    expect(handled).toBe(true);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Vou te transferir agora para nossa retenção.',
      }),
    );
    expect(h.state.convUpdates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ai_autoreply_disabled: true }),
        expect.objectContaining({ assigned_agent_id: 'human-retention' }),
      ]),
    );
  });

  it('handles mid-turn specialist transfer ([[TRANSFER:slug]]) with at most 1 hop', async () => {
    const triage = makeAgent({ id: 'a-triage', name: 'Triagem', slug: 'triagem', is_default: true });
    const sales = makeAgent({
      id: 'a-sales',
      name: 'Vendedor',
      slug: 'vendedor',
      is_default: false,
      apply_tag_ids: ['tag-comercial'],
    });

    // 1st call: router returns none → falls back to default triage
    // 2nd call: triage emits [[TRANSFER:vendedor]]
    // 3rd call: vendedor replies to customer
    h.generateReply
      .mockResolvedValueOnce({
        text: '{"match_type":"none","id":null,"confidence":0.1,"reason":"saudação"}',
        handoff: false,
        usage: null,
      })
      .mockResolvedValueOnce({
        text: '[[TRANSFER:vendedor]]',
        handoff: false,
        usage: null,
      })
      .mockResolvedValueOnce({
        text: 'Oi! Sou do time comercial, como posso montar sua proposta?',
        handoff: false,
        usage: null,
      });

    const result = await runOrchestratedTurn({
      db: {} as never,
      accountId: 'acct-1',
      conversationId: null,
      config: makeAiConfig(),
      data: {
        settings: { ...DEFAULT_ROUTING_SETTINGS, is_enabled: true },
        agents: [triage, sales],
        rules: [],
      },
      messages: [{ role: 'user', content: 'Oi, quero contratar para 10 pessoas' }],
      activeAgentId: null,
      contactTagIds: [],
      replyCount: 0,
      dryRun: true,
    });

    expect(result.handoff).toBe(false);
    expect(result.activeAgentId).toBe('a-sales');
    expect(result.trace.source).toBe('agent_transfer');
    expect(result.trace.transferredFromAgentName).toBe('Triagem');
    expect(result.appliedTagIds).toContain('tag-comercial');
    expect(result.reply).toContain('time comercial');
  });

  it('retries with fallback_model when primary model fails', async () => {
    const sales = makeAgent({
      id: 'a-sales',
      name: 'Vendedor',
      slug: 'vendedor',
      model_override: 'gpt-5.4',
      is_default: true,
    });

    h.generateReply
      .mockRejectedValueOnce(new Error('429 rate limited'))
      .mockResolvedValueOnce({
        text: 'Resposta pelo modelo reserva!',
        handoff: false,
        usage: null,
      });

    const result = await runOrchestratedTurn({
      db: {} as never,
      accountId: 'acct-1',
      conversationId: null,
      config: makeAiConfig(),
      data: {
        settings: {
          ...DEFAULT_ROUTING_SETTINGS,
          is_enabled: true,
          fallback_model: 'gpt-5.4-mini',
        },
        agents: [sales],
        rules: [],
      },
      messages: [{ role: 'user', content: 'Olá' }],
      activeAgentId: 'a-sales',
      contactTagIds: [],
      replyCount: 0,
      dryRun: true,
    });

    expect(result.trace.usedFallbackModel).toBe(true);
    expect(result.trace.modelUsed).toBe('gpt-5.4-mini');
    expect(result.reply).toBe('Resposta pelo modelo reserva!');
  });

  it('executes limit-reached fallback with message and human handoff', async () => {
    const triage = makeAgent({
      id: 'a-triage',
      handoff_agent_id: 'human-1',
      max_replies: 2,
    });
    h.state.settings = {
      ...DEFAULT_ROUTING_SETTINGS,
      is_enabled: true,
      on_limit_reached_action: 'handoff_with_message',
      limit_reached_message: 'Vou chamar um humano para continuar daqui!',
    };
    h.state.agents = [triage];
    h.state.convState = { active_agent_id: 'a-triage', routing_history: [] };
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 2,
    };

    const handled = await dispatchInboundToAiOrchestrator(DISPATCH_ARGS);

    expect(handled).toBe(true);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Vou chamar um humano para continuar daqui!',
      }),
    );
    expect(h.state.convUpdates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ai_autoreply_disabled: true }),
        expect.objectContaining({ assigned_agent_id: 'human-1' }),
      ]),
    );
  });
});
