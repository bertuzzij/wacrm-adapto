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
  cleanKeywordList,
  cleanOptionalText,
  cleanOptionalUuid,
  cleanRequiredText,
  cleanUuidList,
  filterOwnedIds,
  isValidMatchType,
  isValidTargetType,
  verifyAccountMember,
} from '@/adapto/ai-orchestration/server/validate';

type Params = { params: Promise<{ id: string }> };

/**
 * PATCH /api/adapto/ai/orchestration/rules/[id]  (admin+)
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-rule:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid rule id' }, { status: 400 });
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
      const name = cleanRequiredText(body.name, 100);
      if (!name) {
        return NextResponse.json(
          { error: 'Rule name is required' },
          { status: 400 },
        );
      }
      update.name = name;
    }
    if (typeof body.priority === 'number' && Number.isFinite(body.priority)) {
      update.priority = Math.max(0, Math.floor(body.priority));
    }
    if (typeof body.is_active === 'boolean') {
      update.is_active = body.is_active;
    }
    if (typeof body.override_active_agent === 'boolean') {
      update.override_active_agent = body.override_active_agent;
    }
    if ('match_type' in body) {
      if (!isValidMatchType(body.match_type)) {
        return NextResponse.json(
          { error: 'Invalid match_type' },
          { status: 400 },
        );
      }
      update.match_type = body.match_type;
    }
    if ('intent_description' in body) {
      update.intent_description = cleanOptionalText(body.intent_description, 600);
    }
    if ('keywords' in body) {
      update.keywords = cleanKeywordList(body.keywords);
    }
    if ('required_tag_ids' in body) {
      const rawTags = cleanUuidList(body.required_tag_ids);
      update.required_tag_ids = await filterOwnedIds(
        supabase,
        'tags',
        accountId,
        rawTags,
      );
    }
    if ('target_type' in body) {
      if (!isValidTargetType(body.target_type)) {
        return NextResponse.json(
          { error: 'Invalid target_type' },
          { status: 400 },
        );
      }
      update.target_type = body.target_type;
      if (body.target_type !== 'ai_agent') {
        update.target_ai_agent_id = null;
      }
      if (body.target_type !== 'human_agent') {
        update.target_human_agent_id = null;
      }
    }
    if ('target_ai_agent_id' in body) {
      const rawId = cleanOptionalUuid(body.target_ai_agent_id);
      if (rawId) {
        const owned = await filterOwnedIds(
          supabase,
          'adapto_ai_agents',
          accountId,
          [rawId],
        );
        update.target_ai_agent_id = owned[0] ?? null;
      } else {
        update.target_ai_agent_id = null;
      }
    }
    if ('target_human_agent_id' in body) {
      const rawId = cleanOptionalUuid(body.target_human_agent_id);
      update.target_human_agent_id = await verifyAccountMember(
        supabase,
        accountId,
        rawId,
      );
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
    if ('handoff_message' in body) {
      update.handoff_message = cleanOptionalText(body.handoff_message, 1000);
    }

    const { data, error } = await supabase
      .from('adapto_ai_routing_rules')
      .update(update)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('*')
      .maybeSingle();

    if (error) {
      console.error('[ai-orchestration/rules PATCH] error:', error);
      return NextResponse.json(
        { error: 'Failed to update routing rule' },
        { status: 500 },
      );
    }
    if (!data) {
      return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    }

    return NextResponse.json({ rule: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * DELETE /api/adapto/ai/orchestration/rules/[id]  (admin+)
 */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-rule:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid rule id' }, { status: 400 });
    }

    const { error } = await supabase
      .from('adapto_ai_routing_rules')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId);

    if (error) {
      console.error('[ai-orchestration/rules DELETE] error:', error);
      return NextResponse.json(
        { error: 'Failed to delete routing rule' },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
