import { describe, it, expect } from 'vitest';
import {
  DEFAULT_ROUTING_SETTINGS,
  appendRoutingHistory,
  buildOrchestratedHandoffSummary,
  buildRouterSystemPrompt,
  buildSpecialistSystemPrompt,
  evaluateDeterministicRules,
  matchesKeyword,
  normalizeTextForMatch,
  parseRouterDecision,
  parseSpecialistOutput,
  resolveHandoffTarget,
  resolveNoMatchFallback,
  slugifyAgentName,
} from './rules';
import type { AiRoutingRule, AiRoutingSettings, AiSpecialistAgent } from './types';

function makeAgent(overrides: Partial<AiSpecialistAgent> = {}): AiSpecialistAgent {
  return {
    id: 'agent-1',
    account_id: 'acct-1',
    name: 'Recepção',
    slug: 'recepcao',
    description: 'Atendimento inicial',
    system_prompt: 'Seja educado.',
    include_global_context: true,
    model_override: null,
    kb_mode: 'all',
    kb_document_ids: [],
    handoff_agent_id: null,
    handoff_message: null,
    apply_tag_ids: [],
    max_replies: null,
    can_transfer_to_agents: true,
    is_default: false,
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
    name: 'Regra Comercial',
    priority: 1,
    is_active: true,
    match_type: 'keyword',
    intent_description: null,
    keywords: ['orçamento', 'preço'],
    required_tag_ids: [],
    target_type: 'ai_agent',
    target_ai_agent_id: 'agent-sales',
    target_human_agent_id: null,
    apply_tag_ids: ['tag-hot'],
    handoff_message: null,
    override_active_agent: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('ai-orchestration pure rules', () => {
  it('slugifies agent names uniquely without accents', () => {
    expect(slugifyAgentName('Recepção & Triagem')).toBe('recepcao-triagem');
    expect(slugifyAgentName('Agente Vendedor', ['agente-vendedor'])).toBe(
      'agente-vendedor-2',
    );
    expect(
      slugifyAgentName('Agente Vendedor', ['agente-vendedor', 'agente-vendedor-2']),
    ).toBe('agente-vendedor-3');
    expect(slugifyAgentName('   !!!   ')).toBe('agente');
  });

  it('matches keywords ignoring case and accents and guards short tokens', () => {
    expect(normalizeTextForMatch('  Quero ORÇAMENTO agora  ')).toBe(
      'quero orcamento agora',
    );
    expect(matchesKeyword('quero orcamento agora', 'orçamento')).toBe(true);
    expect(matchesKeyword('aceita pix?', 'pix')).toBe(true);
    expect(matchesKeyword('quantos pixels tem?', 'pix')).toBe(false);
  });

  it('evaluates deterministic rules in priority order (tag & keyword)', () => {
    const sales = makeAgent({
      id: 'agent-sales',
      name: 'Vendedor',
      slug: 'vendedor',
      apply_tag_ids: ['tag-sales'],
    });
    const agentsById = new Map([[sales.id, sales]]);

    const rLow = makeRule({
      id: 'r-kw',
      priority: 2,
      match_type: 'keyword',
      keywords: ['comprar'],
      target_type: 'ai_agent',
      target_ai_agent_id: sales.id,
      apply_tag_ids: ['tag-hot'],
    });
    const rHigh = makeRule({
      id: 'r-vip',
      name: 'VIP direto pro gerente',
      priority: 1,
      match_type: 'tag',
      required_tag_ids: ['tag-vip'],
      target_type: 'human_agent',
      target_ai_agent_id: null,
      target_human_agent_id: 'human-vip',
      handoff_message: 'Vou te conectar com seu gerente!',
      apply_tag_ids: ['tag-atendimento-vip'],
    });

    // VIP tag wins because priority=1
    const vipDecision = evaluateDeterministicRules({
      rules: [rLow, rHigh],
      agentsById,
      messageText: 'Quero comprar agora',
      contactTagIds: ['tag-vip'],
      hasActiveAgent: false,
    });
    expect(vipDecision?.kind).toBe('human_handoff');
    if (vipDecision?.kind === 'human_handoff') {
      expect(vipDecision.humanAgentId).toBe('human-vip');
      expect(vipDecision.handoffMessage).toBe('Vou te conectar com seu gerente!');
      expect(vipDecision.applyTagIds).toEqual(['tag-atendimento-vip']);
    }

    // Without VIP tag, keyword routes to Sales AI and merges tags
    const salesDecision = evaluateDeterministicRules({
      rules: [rLow, rHigh],
      agentsById,
      messageText: 'Quero comprar agora',
      contactTagIds: [],
      hasActiveAgent: false,
    });
    expect(salesDecision?.kind).toBe('ai_agent');
    if (salesDecision?.kind === 'ai_agent') {
      expect(salesDecision.agent.id).toBe(sales.id);
      expect(salesDecision.applyTagIds).toEqual(['tag-hot', 'tag-sales']);
    }
  });

  it('respects override_active_agent=false when conversation already has an active agent', () => {
    const sales = makeAgent({ id: 'agent-sales', slug: 'vendedor' });
    const agentsById = new Map([[sales.id, sales]]);
    const rule = makeRule({
      keywords: ['preco'],
      target_ai_agent_id: sales.id,
      override_active_agent: false,
    });

    const skipped = evaluateDeterministicRules({
      rules: [rule],
      agentsById,
      messageText: 'qual o preço?',
      contactTagIds: [],
      hasActiveAgent: true,
    });
    expect(skipped).toBeNull();
  });

  it('parses router JSON output defensively and validates IDs and confidence', () => {
    const validRules = new Set(['rule-1']);
    const validAgents = new Set(['agent-1']);

    expect(
      parseRouterDecision(
        '```json\n{"match_type":"rule","id":"rule-1","confidence":0.88,"reason":"Pediu orçamento"}\n```',
        validRules,
        validAgents,
      ),
    ).toEqual({
      matchType: 'rule',
      id: 'rule-1',
      confidence: 0.88,
      reason: 'Pediu orçamento',
    });

    // Rejects unknown ID
    expect(
      parseRouterDecision(
        '{"match_type":"agent","id":"agent-999","confidence":0.95,"reason":"x"}',
        validRules,
        validAgents,
      ).matchType,
    ).toBe('none');

    // Rejects low confidence
    expect(
      parseRouterDecision(
        '{"match_type":"agent","id":"agent-1","confidence":0.4,"reason":"talvez"}',
        validRules,
        validAgents,
      ).matchType,
    ).toBe('none');

    // Survives invalid JSON
    expect(parseRouterDecision('not json', validRules, validAgents).matchType).toBe(
      'none',
    );
  });

  it('extracts valid [[TRANSFER:slug]] and strips unknown control tokens', () => {
    const peers = new Set(['vendedor', 'suporte']);

    expect(parseSpecialistOutput('[[TRANSFER:vendedor]]', peers)).toEqual({
      text: '',
      handoff: false,
      transferToSlug: 'vendedor',
    });

    // Unknown slug is stripped and does NOT trigger transfer
    expect(
      parseSpecialistOutput('Olá! [[TRANSFER:inexistente]] Como posso ajudar?', peers),
    ).toEqual({
      text: 'Olá!  Como posso ajudar?',
      handoff: false,
      transferToSlug: null,
    });

    // Handoff sentinel
    expect(parseSpecialistOutput('[[HANDOFF]]', peers)).toEqual({
      text: '',
      handoff: true,
      transferToSlug: null,
    });
  });

  it('resolves no-match fallback across default_agent, legacy_prompt, and handoff_human', () => {
    const triage = makeAgent({ id: 'a-triage', name: 'Triagem', is_default: true });
    const sales = makeAgent({ id: 'a-sales', name: 'Vendas', is_default: false });

    const fbDefault = resolveNoMatchFallback({
      settings: { ...DEFAULT_ROUTING_SETTINGS, no_match_action: 'default_agent' },
      agents: [sales, triage],
      globalHandoffAgentId: 'h-global',
    });
    expect(fbDefault.kind).toBe('ai_agent');
    if (fbDefault.kind === 'ai_agent') {
      expect(fbDefault.agent.id).toBe('a-triage');
    }

    const fbLegacy = resolveNoMatchFallback({
      settings: { ...DEFAULT_ROUTING_SETTINGS, no_match_action: 'legacy_prompt' },
      agents: [sales, triage],
      globalHandoffAgentId: null,
    });
    expect(fbLegacy.kind).toBe('legacy_prompt');

    const fbHuman = resolveNoMatchFallback({
      settings: {
        ...DEFAULT_ROUTING_SETTINGS,
        no_match_action: 'handoff_human',
        fallback_human_agent_id: 'h-fb',
        handoff_fallback_message: 'Um instante!',
      },
      agents: [triage],
      globalHandoffAgentId: 'h-global',
    });
    expect(fbHuman.kind).toBe('human_handoff');
    if (fbHuman.kind === 'human_handoff') {
      expect(fbHuman.humanAgentId).toBe('h-fb');
      expect(fbHuman.handoffMessage).toBe('Um instante!');
    }
  });

  it('builds specialist prompt with peer transfers and global context when enabled', () => {
    const triage = makeAgent({
      id: 'a-triage',
      name: 'Triagem',
      slug: 'triagem',
      include_global_context: true,
    });
    const sales = makeAgent({
      id: 'a-sales',
      name: 'Vendedor',
      slug: 'vendedor',
      description: 'Orçamentos e vendas',
    });

    const prompt = buildSpecialistSystemPrompt({
      agent: triage,
      globalPrompt: 'Empresa Acme Ltda.',
      peerAgents: [triage, sales],
      knowledge: ['Plano Pro custa R$ 199/mês'],
    });

    expect(prompt).toContain('[[TRANSFER:vendedor]]');
    expect(prompt).not.toContain('[[TRANSFER:triagem]]');
    expect(prompt).toContain('Empresa Acme Ltda.');
    expect(prompt).toContain('Plano Pro custa R$ 199/mês');
  });

  it('builds router system prompt with rules and active specialist descriptions', () => {
    const sales = makeAgent({
      id: 'a-sales',
      name: 'Vendedor',
      description: 'Fecha vendas',
    });
    const rule = makeRule({
      id: 'r-1',
      match_type: 'intent',
      intent_description: 'Lead quer comprar',
    });
    const prompt = buildRouterSystemPrompt({
      intentRules: [rule],
      agents: [sales],
      activeAgent: null,
    });
    expect(prompt).toContain('Lead quer comprar');
    expect(prompt).toContain('Fecha vendas');
  });

  it('resolves handoff hierarchy (agent > settings > global) and caps routing history', () => {
    const settings: AiRoutingSettings = {
      ...DEFAULT_ROUTING_SETTINGS,
      fallback_human_agent_id: 'h-settings',
      handoff_fallback_message: 'Fallback msg',
    };
    const agent = makeAgent({
      handoff_agent_id: 'h-agent',
      handoff_message: 'Agent msg',
    });

    expect(
      resolveHandoffTarget({
        agent,
        settings,
        globalHandoffAgentId: 'h-global',
      }),
    ).toEqual({
      humanAgentId: 'h-agent',
      customerMessage: 'Agent msg',
    });

    expect(
      resolveHandoffTarget({
        agent: makeAgent({ handoff_agent_id: null, handoff_message: null }),
        settings,
        globalHandoffAgentId: 'h-global',
      }),
    ).toEqual({
      humanAgentId: 'h-settings',
      customerMessage: 'Fallback msg',
    });

    const summary = buildOrchestratedHandoffSummary({
      agentName: 'Vendedor',
      messages: [{ role: 'user', content: 'Quero falar com um gerente' }],
      replyCount: 2,
    });
    expect(summary).toContain('[Vendedor]');
    expect(summary).toContain('após 2 respostas');

    const history = appendRoutingHistory(
      Array.from({ length: 19 }, (_, i) => ({
        at: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`,
        kind: 'sticky_kept' as const,
      })),
      [
        { at: '2026-01-01T00:01:00Z', kind: 'rule_keyword' },
        { at: '2026-01-01T00:02:00Z', kind: 'agent_transfer' },
      ],
      20,
    );
    expect(history).toHaveLength(20);
    expect(history[19].kind).toBe('agent_transfer');
  });
});
