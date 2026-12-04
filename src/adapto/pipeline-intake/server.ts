import type { SupabaseClient } from '@supabase/supabase-js';
import type { ConversationKind } from '@/types';
import {
  buildAutoDealTitle,
  resolveAdvanceStageOnBotReply,
  resolveAdvanceStageOnReply,
  resolveInitialStageId,
  shouldAutoCreateDeal,
  type PipelineIntakeConfig,
  type PipelineStageRef,
} from './rules';

// Serializes concurrent inbound/bot/agent pipeline operations for the same
// (account, contact) within a single server instance so rapid bursts cannot
// insert duplicates or race stage transitions.
const contactLocks = new Map<string, Promise<unknown>>();

async function withContactLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = contactLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  contactLocks.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (contactLocks.get(key) === chained) {
      contactLocks.delete(key);
    }
  }
}

const PIPELINE_INTAKE_SELECT =
  'id, auto_intake_enabled, auto_intake_stage_id, auto_advance_on_bot_reply_stage_id, auto_advance_on_reply_stage_id, auto_intake_ignore_groups';

export interface EnsureInboundDealParams {
  accountId: string;
  ownerUserId: string;
  contactId: string;
  contactName?: string | null;
  contactWaUsername?: string | null;
  contactPhone?: string | null;
  conversationId: string;
  conversationKind?: ConversationKind | null;
  isBackfill?: boolean;
}

export type EnsureInboundDealResult =
  | { action: 'created'; dealId: string | null; pipelineId: string; stageId: string }
  | { action: 'existing'; dealId: string }
  | { action: 'skipped'; reason: string }
  | { action: 'error'; error: string };

/**
 * Ensures an incoming customer conversation has an open deal in the account's
 * active auto-intake pipeline. Best-effort: never throws so webhook delivery
 * is unaffected if something fails.
 */
export async function ensureInboundDeal(
  db: SupabaseClient,
  params: EnsureInboundDealParams,
): Promise<EnsureInboundDealResult> {
  if (params.isBackfill) return { action: 'skipped', reason: 'backfill' };
  if (!params.accountId || !params.contactId) {
    return { action: 'skipped', reason: 'missing_ids' };
  }

  try {
    const { data: pipeline, error: pipeErr } = await db
      .from('pipelines')
      .select(PIPELINE_INTAKE_SELECT)
      .eq('account_id', params.accountId)
      .eq('auto_intake_enabled', true)
      .limit(1)
      .maybeSingle();

    if (pipeErr) {
      console.error('[pipeline-intake] failed to load pipeline:', pipeErr.message);
      return { action: 'error', error: pipeErr.message };
    }

    const config = (pipeline as PipelineIntakeConfig | null) ?? null;
    const preCheck = shouldAutoCreateDeal({
      config,
      conversationKind: params.conversationKind,
      hasOpenDeal: false,
      isBackfill: params.isBackfill,
    });
    if (!preCheck.allow) {
      return { action: 'skipped', reason: preCheck.reason };
    }

    const lockKey = `${params.accountId}:${params.contactId}`;
    return await withContactLock(lockKey, async () => {
      const { data: existingOpen, error: existingErr } = await db
        .from('deals')
        .select('id, conversation_id')
        .eq('account_id', params.accountId)
        .eq('contact_id', params.contactId)
        .eq('status', 'open')
        .limit(1)
        .maybeSingle();

      if (existingErr) {
        console.error('[pipeline-intake] failed to check existing deals:', existingErr.message);
        return { action: 'error', error: existingErr.message };
      }

      if (existingOpen) {
        const existingRow = existingOpen as { id: string; conversation_id?: string | null };
        if (!existingRow.conversation_id && params.conversationId) {
          await db
            .from('deals')
            .update({
              conversation_id: params.conversationId,
              updated_at: new Date().toISOString(),
            })
            .eq('id', existingRow.id);
        }
        return { action: 'existing', dealId: existingRow.id };
      }

      const [stagesRes, accountRes] = await Promise.all([
        db
          .from('pipeline_stages')
          .select('id, position')
          .eq('pipeline_id', config!.id)
          .order('position', { ascending: true }),
        db
          .from('accounts')
          .select('default_currency')
          .eq('id', params.accountId)
          .maybeSingle(),
      ]);

      if (stagesRes.error) {
        console.error('[pipeline-intake] failed to load stages:', stagesRes.error.message);
        return { action: 'error', error: stagesRes.error.message };
      }

      const stages = (stagesRes.data ?? []) as PipelineStageRef[];
      const initialStageId = resolveInitialStageId(config!, stages);
      if (!initialStageId) {
        return { action: 'skipped', reason: 'no_stages' };
      }

      const currency =
        (accountRes.data as { default_currency?: string } | null)?.default_currency ?? 'BRL';

      const title = buildAutoDealTitle({
        name: params.contactName,
        waUsername: params.contactWaUsername,
        phone: params.contactPhone,
      });

      const { data: inserted, error: insertErr } = await db
        .from('deals')
        .insert({
          account_id: params.accountId,
          user_id: params.ownerUserId,
          pipeline_id: config!.id,
          stage_id: initialStageId,
          contact_id: params.contactId,
          conversation_id: params.conversationId,
          title,
          value: 0,
          currency,
          status: 'open',
        })
        .select('id')
        .maybeSingle();

      if (insertErr) {
        console.error('[pipeline-intake] failed to insert deal:', insertErr.message);
        return { action: 'error', error: insertErr.message };
      }

      return {
        action: 'created',
        dealId: (inserted as { id?: string } | null)?.id ?? null,
        pipelineId: config!.id,
        stageId: initialStageId,
      };
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[pipeline-intake] ensureInboundDeal threw:', message);
    return { action: 'error', error: message };
  }
}

export interface AdvanceDealOnBotReplyParams {
  accountId: string;
  contactId: string;
  conversationId?: string | null;
}

export interface AdvanceDealOnReplyParams {
  accountId: string;
  contactId: string;
  conversationId?: string | null;
  /** Required `auth.users.id` of the responding human CRM agent. */
  agentUserId?: string | null;
}

export type AdvanceDealOnReplyResult =
  | { action: 'advanced'; dealIds: string[]; targetStageId: string }
  | { action: 'skipped'; reason: string }
  | { action: 'error'; error: string };

/**
 * Advances open deal(s) still sitting in the initial auto-intake stage to the
 * configured automated-service stage when a Flow, AI Auto-Reply, or Automation
 * responds to the lead. Best-effort: never throws.
 */
export async function advanceDealOnBotReply(
  db: SupabaseClient,
  params: AdvanceDealOnBotReplyParams,
): Promise<AdvanceDealOnReplyResult> {
  if (!params.accountId || !params.contactId) {
    return { action: 'skipped', reason: 'missing_ids' };
  }

  const lockKey = `${params.accountId}:${params.contactId}`;
  try {
    return await withContactLock(lockKey, async () => {
      const { data: pipeline, error: pipeErr } = await db
        .from('pipelines')
        .select(PIPELINE_INTAKE_SELECT)
        .eq('account_id', params.accountId)
        .eq('auto_intake_enabled', true)
        .limit(1)
        .maybeSingle();

      if (pipeErr) {
        console.error('[pipeline-intake] failed to load pipeline for bot advance:', pipeErr.message);
        return { action: 'error', error: pipeErr.message };
      }

      const config = (pipeline as PipelineIntakeConfig | null) ?? null;
      if (!config?.auto_intake_enabled || !config.auto_advance_on_bot_reply_stage_id) {
        return { action: 'skipped', reason: 'not_configured' };
      }

      const [stagesRes, dealsRes] = await Promise.all([
        db
          .from('pipeline_stages')
          .select('id, position')
          .eq('pipeline_id', config.id)
          .order('position', { ascending: true }),
        db
          .from('deals')
          .select('id, stage_id, status, conversation_id')
          .eq('account_id', params.accountId)
          .eq('contact_id', params.contactId)
          .eq('pipeline_id', config.id)
          .eq('status', 'open'),
      ]);

      if (stagesRes.error || dealsRes.error) {
        const msg = stagesRes.error?.message ?? dealsRes.error?.message ?? 'query_failed';
        console.error('[pipeline-intake] failed to query stages/deals for bot advance:', msg);
        return { action: 'error', error: msg };
      }

      const stages = (stagesRes.data ?? []) as PipelineStageRef[];
      const openDeals = (dealsRes.data ?? []) as Array<{
        id: string;
        stage_id: string;
        status: string;
        conversation_id?: string | null;
      }>;

      const nowIso = new Date().toISOString();
      const advancedIds: string[] = [];
      let resolvedTarget: string | null = null;

      for (const deal of openDeals) {
        const targetStageId = resolveAdvanceStageOnBotReply({ config, deal, stages });
        if (!targetStageId) continue;
        resolvedTarget = targetStageId;

        const patch: Record<string, unknown> = {
          stage_id: targetStageId,
          updated_at: nowIso,
        };
        if (!deal.conversation_id && params.conversationId) {
          patch.conversation_id = params.conversationId;
        }

        const { error: updErr } = await db
          .from('deals')
          .update(patch)
          .eq('id', deal.id)
          .eq('stage_id', deal.stage_id);

        if (updErr) {
          console.error('[pipeline-intake] failed to advance deal on bot reply:', updErr.message);
        } else {
          advancedIds.push(deal.id);
        }
      }

      if (advancedIds.length === 0 || !resolvedTarget) {
        return { action: 'skipped', reason: 'no_eligible_deals' };
      }

      return {
        action: 'advanced',
        dealIds: advancedIds,
        targetStageId: resolvedTarget,
      };
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[pipeline-intake] advanceDealOnBotReply threw:', message);
    return { action: 'error', error: message };
  }
}

/**
 * Advances open deal(s) from the initial stage or automated-service stage to
 * the human-agent stage strictly when an authenticated human CRM agent replies.
 * Best-effort: never throws.
 */
export async function advanceDealOnAgentReply(
  db: SupabaseClient,
  params: AdvanceDealOnReplyParams,
): Promise<AdvanceDealOnReplyResult> {
  if (!params.accountId || !params.contactId) {
    return { action: 'skipped', reason: 'missing_ids' };
  }
  const agentUserId = params.agentUserId?.trim();
  if (!agentUserId) {
    return { action: 'skipped', reason: 'no_human_agent' };
  }

  const lockKey = `${params.accountId}:${params.contactId}`;
  try {
    return await withContactLock(lockKey, async () => {
      const { data: pipeline, error: pipeErr } = await db
        .from('pipelines')
        .select(PIPELINE_INTAKE_SELECT)
        .eq('account_id', params.accountId)
        .eq('auto_intake_enabled', true)
        .limit(1)
        .maybeSingle();

      if (pipeErr) {
        console.error('[pipeline-intake] failed to load pipeline for advance:', pipeErr.message);
        return { action: 'error', error: pipeErr.message };
      }

      const config = (pipeline as PipelineIntakeConfig | null) ?? null;
      if (!config?.auto_intake_enabled || !config.auto_advance_on_reply_stage_id) {
        return { action: 'skipped', reason: 'not_configured' };
      }

      const [stagesRes, dealsRes, profileRes] = await Promise.all([
        db
          .from('pipeline_stages')
          .select('id, position')
          .eq('pipeline_id', config.id)
          .order('position', { ascending: true }),
        db
          .from('deals')
          .select('id, stage_id, status, assigned_to, conversation_id')
          .eq('account_id', params.accountId)
          .eq('contact_id', params.contactId)
          .eq('pipeline_id', config.id)
          .eq('status', 'open'),
        db
          .from('profiles')
          .select('id')
          .eq('account_id', params.accountId)
          .eq('user_id', agentUserId)
          .limit(1)
          .maybeSingle(),
      ]);

      if (stagesRes.error || dealsRes.error) {
        const msg = stagesRes.error?.message ?? dealsRes.error?.message ?? 'query_failed';
        console.error('[pipeline-intake] failed to query stages/deals for advance:', msg);
        return { action: 'error', error: msg };
      }

      const stages = (stagesRes.data ?? []) as PipelineStageRef[];
      const openDeals = (dealsRes.data ?? []) as Array<{
        id: string;
        stage_id: string;
        status: string;
        assigned_to?: string | null;
        conversation_id?: string | null;
      }>;

      const agentProfileId = (profileRes.data as { id?: string } | null)?.id ?? null;
      const nowIso = new Date().toISOString();
      const advancedIds: string[] = [];
      let resolvedTarget: string | null = null;

      for (const deal of openDeals) {
        const targetStageId = resolveAdvanceStageOnReply({ config, deal, stages });
        if (!targetStageId) continue;
        resolvedTarget = targetStageId;

        const patch: Record<string, unknown> = {
          stage_id: targetStageId,
          updated_at: nowIso,
        };
        if (!deal.assigned_to && agentProfileId) {
          patch.assigned_to = agentProfileId;
        }
        if (!deal.conversation_id && params.conversationId) {
          patch.conversation_id = params.conversationId;
        }

        const { error: updErr } = await db
          .from('deals')
          .update(patch)
          .eq('id', deal.id)
          .eq('stage_id', deal.stage_id);

        if (updErr) {
          console.error('[pipeline-intake] failed to advance deal:', updErr.message);
        } else {
          advancedIds.push(deal.id);
        }
      }

      if (advancedIds.length === 0 || !resolvedTarget) {
        return { action: 'skipped', reason: 'no_eligible_deals' };
      }

      return {
        action: 'advanced',
        dealIds: advancedIds,
        targetStageId: resolvedTarget,
      };
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[pipeline-intake] advanceDealOnAgentReply threw:', message);
    return { action: 'error', error: message };
  }
}
