import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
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

/**
 * POST /api/adapto/ai/orchestration/rules  (admin+)
 * Cria uma nova regra de roteamento priorizada.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-orch-rule:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const name = cleanRequiredText(body.name, 100);
    if (!name) {
      return NextResponse.json(
        { error: 'Rule name is required' },
        { status: 400 },
      );
    }

    if (!isValidMatchType(body.match_type)) {
      return NextResponse.json({ error: 'Invalid match_type' }, { status: 400 });
    }
    if (!isValidTargetType(body.target_type)) {
      return NextResponse.json({ error: 'Invalid target_type' }, { status: 400 });
    }

    const matchType = body.match_type;
    const targetType = body.target_type;

    const intentDescription =
      matchType === 'intent'
        ? cleanRequiredText(body.intent_description, 600)
        : null;
    const keywords =
      matchType === 'keyword' ? cleanKeywordList(body.keywords) : [];
    const rawRequiredTags =
      matchType === 'tag' ? cleanUuidList(body.required_tag_ids) : [];

    if (matchType === 'intent' && !intentDescription) {
      return NextResponse.json(
        { error: 'Intent description is required for intent rules' },
        { status: 400 },
      );
    }
    if (matchType === 'keyword' && keywords.length === 0) {
      return NextResponse.json(
        { error: 'At least one keyword is required for keyword rules' },
        { status: 400 },
      );
    }

    const rawTargetAiId =
      targetType === 'ai_agent' ? cleanOptionalUuid(body.target_ai_agent_id) : null;
    const rawTargetHumanId =
      targetType === 'human_agent'
        ? cleanOptionalUuid(body.target_human_agent_id)
        : null;
    const rawApplyTags = cleanUuidList(body.apply_tag_ids);

    const [
      existingRes,
      requiredTagIds,
      applyTagIds,
      ownedTargetAi,
      targetHumanId,
    ] = await Promise.all([
      supabase
        .from('adapto_ai_routing_rules')
        .select('priority')
        .eq('account_id', accountId),
      filterOwnedIds(supabase, 'tags', accountId, rawRequiredTags),
      filterOwnedIds(supabase, 'tags', accountId, rawApplyTags),
      rawTargetAiId
        ? filterOwnedIds(supabase, 'adapto_ai_agents', accountId, [rawTargetAiId])
        : Promise.resolve([]),
      verifyAccountMember(supabase, accountId, rawTargetHumanId),
    ]);

    if (matchType === 'tag' && requiredTagIds.length === 0) {
      return NextResponse.json(
        { error: 'At least one valid tag is required for tag rules' },
        { status: 400 },
      );
    }
    if (targetType === 'ai_agent' && ownedTargetAi.length === 0) {
      return NextResponse.json(
        { error: 'Select a valid target specialist agent' },
        { status: 400 },
      );
    }
    if (targetType === 'human_agent' && !targetHumanId) {
      return NextResponse.json(
        { error: 'Select a valid target human agent' },
        { status: 400 },
      );
    }

    const existingRows = (existingRes.data ?? []) as { priority: number }[];
    const nextPriority =
      existingRows.reduce((max, r) => Math.max(max, r.priority ?? 0), 0) + 1;

    const priority =
      typeof body.priority === 'number' && Number.isFinite(body.priority)
        ? Math.max(0, Math.floor(body.priority))
        : nextPriority;

    const { data, error } = await supabase
      .from('adapto_ai_routing_rules')
      .insert({
        account_id: accountId,
        name,
        priority,
        is_active:
          typeof body.is_active === 'boolean' ? body.is_active : true,
        match_type: matchType,
        intent_description: intentDescription,
        keywords,
        required_tag_ids: requiredTagIds,
        target_type: targetType,
        target_ai_agent_id: ownedTargetAi[0] ?? null,
        target_human_agent_id: targetHumanId,
        apply_tag_ids: applyTagIds,
        handoff_message: cleanOptionalText(body.handoff_message, 1000),
        override_active_agent:
          typeof body.override_active_agent === 'boolean'
            ? body.override_active_agent
            : true,
      })
      .select('*')
      .single();

    if (error) {
      console.error('[ai-orchestration/rules POST] error:', error);
      return NextResponse.json(
        { error: 'Failed to create routing rule' },
        { status: 500 },
      );
    }

    return NextResponse.json({ rule: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
