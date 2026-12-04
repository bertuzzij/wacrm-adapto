import type { ConversationKind, DealStatus } from '@/types';

export interface PipelineIntakeConfig {
  id: string;
  auto_intake_enabled?: boolean | null;
  auto_intake_stage_id?: string | null;
  auto_advance_on_bot_reply_stage_id?: string | null;
  auto_advance_on_reply_stage_id?: string | null;
  auto_intake_ignore_groups?: boolean | null;
}

export interface PipelineStageRef {
  id: string;
  position: number;
}

export interface DealStageCandidate {
  id: string;
  stage_id: string;
  status?: DealStatus | string | null;
}

export type AutoCreateDecision =
  | { allow: true; reason: 'ok' }
  | {
      allow: false;
      reason: 'disabled' | 'backfill' | 'group_ignored' | 'already_has_open_deal';
    };

/**
 * Resolves the initial stage for auto-created deals: uses the explicitly
 * configured `auto_intake_stage_id` when it still exists in the pipeline,
 * otherwise falls back to the lowest-position stage.
 */
export function resolveInitialStageId(
  config: Pick<PipelineIntakeConfig, 'auto_intake_stage_id'>,
  stages: readonly PipelineStageRef[],
): string | null {
  if (stages.length === 0) return null;
  if (
    config.auto_intake_stage_id &&
    stages.some((s) => s.id === config.auto_intake_stage_id)
  ) {
    return config.auto_intake_stage_id;
  }
  const sorted = [...stages].sort((a, b) => a.position - b.position);
  return sorted[0]?.id ?? null;
}

/**
 * Pure decision gate for whether an inbound WhatsApp message should create
 * a new open deal in the account's auto-intake pipeline.
 */
export function shouldAutoCreateDeal(args: {
  config: PipelineIntakeConfig | null | undefined;
  conversationKind?: ConversationKind | null;
  hasOpenDeal: boolean;
  isBackfill?: boolean;
}): AutoCreateDecision {
  if (args.isBackfill) return { allow: false, reason: 'backfill' };
  if (!args.config?.auto_intake_enabled) return { allow: false, reason: 'disabled' };
  const ignoreGroups = args.config.auto_intake_ignore_groups ?? true;
  if (ignoreGroups && args.conversationKind === 'group') {
    return { allow: false, reason: 'group_ignored' };
  }
  if (args.hasOpenDeal) return { allow: false, reason: 'already_has_open_deal' };
  return { allow: true, reason: 'ok' };
}

/**
 * Returns the target stage ID when a Flow / AI Auto-Reply / Automation sends
 * a reply to the lead, or `null` if the deal should stay untouched.
 *
 * Safety rule: only advances `open` deals still sitting in the initial stage,
 * so a bot reply NEVER pulls a deal back from the human agent stage or any
 * manually progressed stage.
 */
export function resolveAdvanceStageOnBotReply(args: {
  config: PipelineIntakeConfig | null | undefined;
  deal: DealStageCandidate;
  stages: readonly PipelineStageRef[];
}): string | null {
  const { config, deal, stages } = args;
  if (!config?.auto_intake_enabled) return null;
  const targetStageId = config.auto_advance_on_bot_reply_stage_id;
  if (!targetStageId) return null;
  if (deal.status && deal.status !== 'open') return null;
  if (!stages.some((s) => s.id === targetStageId)) return null;

  const initialStageId = resolveInitialStageId(config, stages);
  if (!initialStageId || initialStageId === targetStageId) return null;
  if (deal.stage_id !== initialStageId) return null;

  return targetStageId;
}

/**
 * Returns the target stage ID when an authenticated human CRM agent replies
 * to the lead, or `null` if the deal should stay untouched.
 *
 * Safety rule: advances `open` deals currently in the initial stage OR in the
 * automated (Flow / AI / Automation) stage, so stepping in takes ownership
 * cleanly without ever overwriting later funnel stages (e.g. Proposal Sent).
 */
export function resolveAdvanceStageOnReply(args: {
  config: PipelineIntakeConfig | null | undefined;
  deal: DealStageCandidate;
  stages: readonly PipelineStageRef[];
}): string | null {
  const { config, deal, stages } = args;
  if (!config?.auto_intake_enabled) return null;
  const targetStageId = config.auto_advance_on_reply_stage_id;
  if (!targetStageId) return null;
  if (deal.status && deal.status !== 'open') return null;
  if (!stages.some((s) => s.id === targetStageId)) return null;
  if (deal.stage_id === targetStageId) return null;

  const initialStageId = resolveInitialStageId(config, stages);
  if (!initialStageId) return null;

  const eligibleSourceStages = new Set<string>([initialStageId]);
  if (
    config.auto_advance_on_bot_reply_stage_id &&
    stages.some((s) => s.id === config.auto_advance_on_bot_reply_stage_id)
  ) {
    eligibleSourceStages.add(config.auto_advance_on_bot_reply_stage_id);
  }

  if (!eligibleSourceStages.has(deal.stage_id)) return null;

  return targetStageId;
}

/**
 * Builds a clean, human-readable deal title from the contact's identity.
 */
export function buildAutoDealTitle(contact: {
  name?: string | null;
  waUsername?: string | null;
  phone?: string | null;
  fallback?: string;
}): string {
  const name = contact.name?.trim();
  if (name) return name;

  const username = contact.waUsername?.trim().replace(/^@/, '');
  if (username) return `@${username}`;

  const phone = contact.phone?.trim();
  if (phone) return phone;

  return contact.fallback ?? 'Novo Lead';
}
