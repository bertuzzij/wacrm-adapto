import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  buildStarterPack,
  slugifyAgentName,
} from '@/adapto/ai-orchestration/rules';

/**
 * POST /api/adapto/ai/orchestration/starter  (admin+)
 * Cria o pacote inicial pronto (Recepção & Triagem + Agente Vendedor + Suporte
 * + 2 regras de intenção) e define Recepção & Triagem como fallback padrão.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-starter:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const { data: existingAgents } = await supabase
      .from('adapto_ai_agents')
      .select('slug, is_default, sort_order')
      .eq('account_id', accountId);

    const existingRows = (existingAgents ?? []) as {
      slug: string;
      is_default: boolean;
      sort_order: number;
    }[];
    const usedSlugs = existingRows.map((r) => r.slug);
    const hasDefault = existingRows.some((r) => r.is_default);
    const baseOrder =
      existingRows.reduce((max, r) => Math.max(max, r.sort_order ?? 0), -1) + 1;

    const pack = buildStarterPack();
    const createdByTemplateSlug = new Map<string, string>();
    const createdAgents = [];

    for (let i = 0; i < pack.agents.length; i++) {
      const tpl = pack.agents[i];
      const uniqueSlug = slugifyAgentName(tpl.name, usedSlugs);
      usedSlugs.push(uniqueSlug);

      const { data: inserted, error } = await supabase
        .from('adapto_ai_agents')
        .insert({
          account_id: accountId,
          name: tpl.name,
          slug: uniqueSlug,
          description: tpl.description,
          system_prompt: tpl.system_prompt,
          include_global_context: tpl.include_global_context,
          kb_mode: tpl.kb_mode,
          can_transfer_to_agents: tpl.can_transfer_to_agents,
          is_default: !hasDefault && tpl.is_default,
          is_active: tpl.is_active,
          sort_order: baseOrder + i,
          created_by: userId,
        })
        .select('*')
        .single();

      if (error || !inserted) {
        console.error('[ai-orchestration/starter] agent insert error:', error);
        return NextResponse.json(
          { error: 'Failed to create starter agents' },
          { status: 500 },
        );
      }
      createdByTemplateSlug.set(tpl.slug, inserted.id);
      createdAgents.push(inserted);
    }

    const { data: existingRules } = await supabase
      .from('adapto_ai_routing_rules')
      .select('priority')
      .eq('account_id', accountId);
    const basePriority =
      ((existingRules ?? []) as { priority: number }[]).reduce(
        (max, r) => Math.max(max, r.priority ?? 0),
        0,
      ) + 1;

    const createdRules = [];
    for (let i = 0; i < pack.rules.length; i++) {
      const tpl = pack.rules[i];
      const targetId = createdByTemplateSlug.get(tpl.target_slug) ?? null;
      if (!targetId) continue;

      const { data: insertedRule } = await supabase
        .from('adapto_ai_routing_rules')
        .insert({
          account_id: accountId,
          name: tpl.name,
          priority: basePriority + i,
          is_active: true,
          match_type: tpl.match_type,
          intent_description: tpl.intent_description,
          target_type: 'ai_agent',
          target_ai_agent_id: targetId,
          override_active_agent: tpl.override_active_agent,
        })
        .select('*')
        .single();

      if (insertedRule) createdRules.push(insertedRule);
    }

    // Garante registro de settings apontando fallback para Recepção & Triagem
    const triageId = createdByTemplateSlug.get('recepcao-triagem') ?? null;
    if (triageId && !hasDefault) {
      await supabase.from('adapto_ai_routing_settings').upsert(
        {
          account_id: accountId,
          no_match_action: 'default_agent',
          fallback_ai_agent_id: triageId,
        },
        { onConflict: 'account_id' },
      );
    }

    return NextResponse.json(
      { agents: createdAgents, rules: createdRules },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
