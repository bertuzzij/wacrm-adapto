import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  cleanOptionalText,
  cleanOptionalUuid,
  cleanRequiredText,
  cleanUuidList,
  filterOwnedIds,
  isValidKbMode,
  verifyAccountMember,
} from '@/adapto/ai-orchestration/server/validate';

type Params = { params: Promise<{ id: string }> };

/**
 * PATCH /api/adapto/ai/orchestration/agents/[id]  (admin+)
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-agent:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid agent id' }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const update: Record<string, unknown> = {};

    if ('name' in body) {
      const name = cleanRequiredText(body.name, 80);
      if (!name) {
        return NextResponse.json(
          { error: 'Agent name is required' },
          { status: 400 },
        );
      }
      update.name = name;
    }
    if ('description' in body) {
      update.description = cleanOptionalText(body.description, 500) ?? '';
    }
    if ('system_prompt' in body) {
      update.system_prompt = cleanOptionalText(body.system_prompt, 12_000) ?? '';
    }
    if (typeof body.include_global_context === 'boolean') {
      update.include_global_context = body.include_global_context;
    }
    if ('model_override' in body) {
      update.model_override = cleanOptionalText(body.model_override, 120);
    }
    if ('kb_mode' in body) {
      if (!isValidKbMode(body.kb_mode)) {
        return NextResponse.json({ error: 'Invalid kb_mode' }, { status: 400 });
      }
      update.kb_mode = body.kb_mode;
      if (body.kb_mode !== 'selected') {
        update.kb_document_ids = [];
      }
    }
    if ('kb_document_ids' in body) {
      const rawIds = cleanUuidList(body.kb_document_ids);
      update.kb_document_ids = await filterOwnedIds(
        supabase,
        'ai_knowledge_documents',
        accountId,
        rawIds,
      );
    }
    if ('handoff_agent_id' in body) {
      const rawHandoff = cleanOptionalUuid(body.handoff_agent_id);
      update.handoff_agent_id = await verifyAccountMember(
        supabase,
        accountId,
        rawHandoff,
      );
    }
    if ('handoff_message' in body) {
      update.handoff_message = cleanOptionalText(body.handoff_message, 1000);
    }
    if ('apply_tag_ids' in body) {
      const rawTags = cleanUuidList(body.apply_tag_ids);
      update.apply_tag_ids = await filterOwnedIds(
        supabase,
        'tags',
        accountId,
        rawTags,
      );
    }
    if ('max_replies' in body) {
      if (
        body.max_replies === null ||
        body.max_replies === undefined ||
        body.max_replies === ''
      ) {
        update.max_replies = null;
      } else {
        const parsed = Number(body.max_replies);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 50) {
          return NextResponse.json(
            { error: 'max_replies must be between 1 and 50' },
            { status: 400 },
          );
        }
        update.max_replies = Math.floor(parsed);
      }
    }
    if (typeof body.can_transfer_to_agents === 'boolean') {
      update.can_transfer_to_agents = body.can_transfer_to_agents;
    }
    if (typeof body.is_active === 'boolean') {
      update.is_active = body.is_active;
    }
    if (typeof body.is_default === 'boolean') {
      if (body.is_default) {
        await supabase
          .from('adapto_ai_agents')
          .update({ is_default: false })
          .eq('account_id', accountId)
          .neq('id', id);
      }
      update.is_default = body.is_default;
    }

    const { data, error } = await supabase
      .from('adapto_ai_agents')
      .update(update)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('*')
      .maybeSingle();

    if (error) {
      console.error('[ai-orchestration/agents PATCH] error:', error);
      return NextResponse.json(
        { error: 'Failed to update specialist agent' },
        { status: 500 },
      );
    }
    if (!data) {
      return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
    }

    return NextResponse.json({ agent: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * DELETE /api/adapto/ai/orchestration/agents/[id]  (admin+)
 */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-agent:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid agent id' }, { status: 400 });
    }

    const { error } = await supabase
      .from('adapto_ai_agents')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId);

    if (error) {
      console.error('[ai-orchestration/agents DELETE] error:', error);
      return NextResponse.json(
        { error: 'Failed to delete specialist agent' },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
