import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { slugifyAgentName } from '@/adapto/ai-orchestration/rules';
import {
  cleanOptionalText,
  cleanOptionalUuid,
  cleanRequiredText,
  cleanUuidList,
  filterOwnedIds,
  isValidKbMode,
  verifyAccountMember,
} from '@/adapto/ai-orchestration/server/validate';

/**
 * POST /api/adapto/ai/orchestration/agents  (admin+)
 * Cria um novo agente especialista de IA para a conta.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-agent:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const name = cleanRequiredText(body.name, 80);
    if (!name) {
      return NextResponse.json(
        { error: 'Agent name is required' },
        { status: 400 },
      );
    }

    const kbMode = isValidKbMode(body.kb_mode) ? body.kb_mode : 'all';
    const rawKbIds = cleanUuidList(body.kb_document_ids);
    const rawTagIds = cleanUuidList(body.apply_tag_ids);
    const rawHandoffId = cleanOptionalUuid(body.handoff_agent_id);

    const [existingAgentsRes, kbDocIds, applyTagIds, handoffAgentId] =
      await Promise.all([
        supabase
          .from('adapto_ai_agents')
          .select('slug, sort_order')
          .eq('account_id', accountId),
        kbMode === 'selected'
          ? filterOwnedIds(supabase, 'ai_knowledge_documents', accountId, rawKbIds)
          : Promise.resolve([]),
        filterOwnedIds(supabase, 'tags', accountId, rawTagIds),
        verifyAccountMember(supabase, accountId, rawHandoffId),
      ]);

    const existingRows = (existingAgentsRes.data ?? []) as {
      slug: string;
      sort_order: number;
    }[];
    const slug = slugifyAgentName(
      name,
      existingRows.map((r) => r.slug),
    );
    const nextSortOrder =
      existingRows.reduce((max, r) => Math.max(max, r.sort_order ?? 0), -1) + 1;

    // Primeiro agente criado automaticamente vira padrão se não especificado
    const isDefault =
      typeof body.is_default === 'boolean'
        ? body.is_default
        : existingRows.length === 0;

    let maxReplies: number | null = null;
    if (body.max_replies !== null && body.max_replies !== undefined && body.max_replies !== '') {
      const parsed = Number(body.max_replies);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
        maxReplies = Math.floor(parsed);
      }
    }

    if (isDefault) {
      await supabase
        .from('adapto_ai_agents')
        .update({ is_default: false })
        .eq('account_id', accountId)
        .eq('is_default', true);
    }

    const { data, error } = await supabase
      .from('adapto_ai_agents')
      .insert({
        account_id: accountId,
        name,
        slug,
        description: cleanOptionalText(body.description, 500) ?? '',
        system_prompt: cleanOptionalText(body.system_prompt, 12_000) ?? '',
        include_global_context:
          typeof body.include_global_context === 'boolean'
            ? body.include_global_context
            : true,
        model_override: cleanOptionalText(body.model_override, 120),
        kb_mode: kbMode,
        kb_document_ids: kbDocIds,
        handoff_agent_id: handoffAgentId,
        handoff_message: cleanOptionalText(body.handoff_message, 1000),
        apply_tag_ids: applyTagIds,
        max_replies: maxReplies,
        can_transfer_to_agents:
          typeof body.can_transfer_to_agents === 'boolean'
            ? body.can_transfer_to_agents
            : true,
        is_default: isDefault,
        is_active:
          typeof body.is_active === 'boolean' ? body.is_active : true,
        sort_order: nextSortOrder,
        created_by: userId,
      })
      .select('*')
      .single();

    if (error) {
      console.error('[ai-orchestration/agents POST] error:', error);
      return NextResponse.json(
        { error: 'Failed to create specialist agent' },
        { status: 500 },
      );
    }

    return NextResponse.json({ agent: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
