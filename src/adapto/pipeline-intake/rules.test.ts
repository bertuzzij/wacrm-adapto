import { describe, expect, it } from 'vitest';
import {
  buildAutoDealTitle,
  resolveAdvanceStageOnBotReply,
  resolveAdvanceStageOnReply,
  resolveInitialStageId,
  shouldAutoCreateDeal,
  type PipelineIntakeConfig,
  type PipelineStageRef,
} from './rules';

const STAGES: PipelineStageRef[] = [
  { id: 'st-bot', position: 1 },
  { id: 'st-1', position: 0 },
  { id: 'st-human', position: 2 },
  { id: 'st-proposal', position: 3 },
];

const ENABLED_CONFIG: PipelineIntakeConfig = {
  id: 'pipe-1',
  auto_intake_enabled: true,
  auto_intake_stage_id: 'st-1',
  auto_advance_on_bot_reply_stage_id: 'st-bot',
  auto_advance_on_reply_stage_id: 'st-human',
  auto_intake_ignore_groups: true,
};

describe('resolveInitialStageId', () => {
  it('uses configured auto_intake_stage_id when present in stages', () => {
    expect(
      resolveInitialStageId({ auto_intake_stage_id: 'st-bot' }, STAGES),
    ).toBe('st-bot');
  });

  it('falls back to lowest-position stage when configured stage is null or deleted', () => {
    expect(resolveInitialStageId({ auto_intake_stage_id: null }, STAGES)).toBe(
      'st-1',
    );
    expect(
      resolveInitialStageId({ auto_intake_stage_id: 'st-deleted' }, STAGES),
    ).toBe('st-1');
  });

  it('returns null when pipeline has no stages', () => {
    expect(resolveInitialStageId({ auto_intake_stage_id: 'st-1' }, [])).toBeNull();
  });
});

describe('shouldAutoCreateDeal', () => {
  it('allows creation for direct message without an open deal', () => {
    expect(
      shouldAutoCreateDeal({
        config: ENABLED_CONFIG,
        conversationKind: 'direct',
        hasOpenDeal: false,
      }),
    ).toEqual({ allow: true, reason: 'ok' });
  });

  it('blocks when auto-intake is disabled or missing', () => {
    expect(
      shouldAutoCreateDeal({
        config: null,
        conversationKind: 'direct',
        hasOpenDeal: false,
      }),
    ).toEqual({ allow: false, reason: 'disabled' });

    expect(
      shouldAutoCreateDeal({
        config: { ...ENABLED_CONFIG, auto_intake_enabled: false },
        conversationKind: 'direct',
        hasOpenDeal: false,
      }),
    ).toEqual({ allow: false, reason: 'disabled' });
  });

  it('blocks backfill messages', () => {
    expect(
      shouldAutoCreateDeal({
        config: ENABLED_CONFIG,
        conversationKind: 'direct',
        hasOpenDeal: false,
        isBackfill: true,
      }),
    ).toEqual({ allow: false, reason: 'backfill' });
  });

  it('ignores groups by default but allows when auto_intake_ignore_groups is false', () => {
    expect(
      shouldAutoCreateDeal({
        config: ENABLED_CONFIG,
        conversationKind: 'group',
        hasOpenDeal: false,
      }),
    ).toEqual({ allow: false, reason: 'group_ignored' });

    expect(
      shouldAutoCreateDeal({
        config: { ...ENABLED_CONFIG, auto_intake_ignore_groups: false },
        conversationKind: 'group',
        hasOpenDeal: false,
      }),
    ).toEqual({ allow: true, reason: 'ok' });
  });

  it('does not duplicate when contact already has an open deal', () => {
    expect(
      shouldAutoCreateDeal({
        config: ENABLED_CONFIG,
        conversationKind: 'direct',
        hasOpenDeal: true,
      }),
    ).toEqual({ allow: false, reason: 'already_has_open_deal' });
  });
});

describe('resolveAdvanceStageOnBotReply', () => {
  it('advances open deal from initial stage to bot stage', () => {
    expect(
      resolveAdvanceStageOnBotReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-1', status: 'open' },
        stages: STAGES,
      }),
    ).toBe('st-bot');
  });

  it('never pulls back a deal already in the human or later stage', () => {
    expect(
      resolveAdvanceStageOnBotReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-human', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();
    expect(
      resolveAdvanceStageOnBotReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-proposal', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();
  });

  it('returns null when bot stage is unset or equals initial stage', () => {
    expect(
      resolveAdvanceStageOnBotReply({
        config: { ...ENABLED_CONFIG, auto_advance_on_bot_reply_stage_id: null },
        deal: { id: 'd-1', stage_id: 'st-1', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();
    expect(
      resolveAdvanceStageOnBotReply({
        config: { ...ENABLED_CONFIG, auto_advance_on_bot_reply_stage_id: 'st-1' },
        deal: { id: 'd-1', stage_id: 'st-1', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();
  });
});

describe('resolveAdvanceStageOnReply', () => {
  it('advances open deal from initial stage to human agent stage', () => {
    expect(
      resolveAdvanceStageOnReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-1', status: 'open' },
        stages: STAGES,
      }),
    ).toBe('st-human');
  });

  it('advances open deal from bot stage to human agent stage when a human steps in', () => {
    expect(
      resolveAdvanceStageOnReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-bot', status: 'open' },
        stages: STAGES,
      }),
    ).toBe('st-human');
  });

  it('never overwrites a deal already moved to a later stage', () => {
    expect(
      resolveAdvanceStageOnReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-proposal', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();
  });

  it('ignores won or lost deals', () => {
    expect(
      resolveAdvanceStageOnReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-1', status: 'won' },
        stages: STAGES,
      }),
    ).toBeNull();
    expect(
      resolveAdvanceStageOnReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-bot', status: 'lost' },
        stages: STAGES,
      }),
    ).toBeNull();
  });

  it('returns null when target stage is unset, deleted, or already reached', () => {
    expect(
      resolveAdvanceStageOnReply({
        config: { ...ENABLED_CONFIG, auto_advance_on_reply_stage_id: null },
        deal: { id: 'd-1', stage_id: 'st-1', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();

    expect(
      resolveAdvanceStageOnReply({
        config: ENABLED_CONFIG,
        deal: { id: 'd-1', stage_id: 'st-human', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();

    expect(
      resolveAdvanceStageOnReply({
        config: { ...ENABLED_CONFIG, auto_advance_on_reply_stage_id: 'st-gone' },
        deal: { id: 'd-1', stage_id: 'st-1', status: 'open' },
        stages: STAGES,
      }),
    ).toBeNull();
  });
});

describe('buildAutoDealTitle', () => {
  it('prioritizes contact name, then username, then phone, then fallback', () => {
    expect(
      buildAutoDealTitle({ name: '  Maria Silva  ', waUsername: 'maria', phone: '5511999999999' }),
    ).toBe('Maria Silva');
    expect(
      buildAutoDealTitle({ name: '   ', waUsername: '@maria_s', phone: '5511999999999' }),
    ).toBe('@maria_s');
    expect(
      buildAutoDealTitle({ name: null, waUsername: null, phone: '5511999999999' }),
    ).toBe('5511999999999');
    expect(buildAutoDealTitle({})).toBe('Novo Lead');
  });
});
