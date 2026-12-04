import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  advanceDealOnAgentReply,
  advanceDealOnBotReply,
  ensureInboundDeal,
} from './server';

interface FakeDbState {
  pipelines: Array<Record<string, unknown>>;
  pipeline_stages: Array<Record<string, unknown>>;
  deals: Array<Record<string, unknown>>;
  accounts: Array<Record<string, unknown>>;
  profiles: Array<Record<string, unknown>>;
}

function createFakeDb(state: FakeDbState): SupabaseClient {
  let dealSeq = 1;

  function makeQuery(table: keyof FakeDbState) {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let mode: 'select' | 'insert' | 'update' = 'select';
    let payload: Record<string, unknown> | null = null;

    const api: Record<string, unknown> = {
      select() {
        return api;
      },
      insert(row: Record<string, unknown>) {
        mode = 'insert';
        payload = row;
        return api;
      },
      update(patch: Record<string, unknown>) {
        mode = 'update';
        payload = patch;
        return api;
      },
      eq(col: string, val: unknown) {
        filters.push((row) => row[col] === val);
        return api;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending ?? true;
        return api;
      },
      limit(n: number) {
        limitCount = n;
        return api;
      },
      maybeSingle() {
        return run(true);
      },
      then(resolve: (value: unknown) => void, reject?: (err: unknown) => void) {
        return run(false).then(resolve, reject);
      },
    };

    async function run(single: boolean) {
      const rows = state[table];
      if (mode === 'insert' && payload) {
        const created = { id: `deal-${dealSeq++}`, ...payload };
        rows.push(created);
        return { data: single ? created : [created], error: null };
      }

      let matched = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === 'update' && payload) {
        for (const r of matched) {
          Object.assign(r, payload);
        }
        return { data: single ? (matched[0] ?? null) : matched, error: null };
      }

      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = Number(a[col] ?? 0);
          const bv = Number(b[col] ?? 0);
          return orderAsc ? av - bv : bv - av;
        });
      }
      if (limitCount !== null) {
        matched = matched.slice(0, limitCount);
      }

      return { data: single ? (matched[0] ?? null) : matched, error: null };
    }

    return api;
  }

  return {
    from(table: string) {
      return makeQuery(table as keyof FakeDbState);
    },
  } as unknown as SupabaseClient;
}

function baseState(): FakeDbState {
  return {
    pipelines: [
      {
        id: 'pipe-1',
        account_id: 'acc-1',
        auto_intake_enabled: true,
        auto_intake_stage_id: 'st-new',
        auto_advance_on_bot_reply_stage_id: 'st-bot',
        auto_advance_on_reply_stage_id: 'st-human',
        auto_intake_ignore_groups: true,
      },
    ],
    pipeline_stages: [
      { id: 'st-new', pipeline_id: 'pipe-1', position: 0 },
      { id: 'st-bot', pipeline_id: 'pipe-1', position: 1 },
      { id: 'st-human', pipeline_id: 'pipe-1', position: 2 },
      { id: 'st-proposal', pipeline_id: 'pipe-1', position: 3 },
    ],
    deals: [],
    accounts: [{ id: 'acc-1', default_currency: 'BRL' }],
    profiles: [{ id: 'prof-1', account_id: 'acc-1', user_id: 'user-agent-1' }],
  };
}

describe('ensureInboundDeal', () => {
  it('creates an open deal linked to contact and conversation', async () => {
    const state = baseState();
    const db = createFakeDb(state);

    const res = await ensureInboundDeal(db, {
      accountId: 'acc-1',
      ownerUserId: 'user-owner',
      contactId: 'contact-1',
      contactName: 'Ana Paula',
      contactPhone: '5511999990000',
      conversationId: 'conv-1',
      conversationKind: 'direct',
    });

    expect(res).toEqual({
      action: 'created',
      dealId: 'deal-1',
      pipelineId: 'pipe-1',
      stageId: 'st-new',
    });
    expect(state.deals).toHaveLength(1);
    expect(state.deals[0]).toMatchObject({
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-new',
      contact_id: 'contact-1',
      conversation_id: 'conv-1',
      title: 'Ana Paula',
      currency: 'BRL',
      status: 'open',
    });
  });

  it('does not duplicate on concurrent burst of messages from the same contact', async () => {
    const state = baseState();
    const db = createFakeDb(state);

    const [r1, r2, r3] = await Promise.all([
      ensureInboundDeal(db, {
        accountId: 'acc-1',
        ownerUserId: 'user-owner',
        contactId: 'contact-burst',
        contactName: 'Carlos',
        conversationId: 'conv-burst',
        conversationKind: 'direct',
      }),
      ensureInboundDeal(db, {
        accountId: 'acc-1',
        ownerUserId: 'user-owner',
        contactId: 'contact-burst',
        contactName: 'Carlos',
        conversationId: 'conv-burst',
        conversationKind: 'direct',
      }),
      ensureInboundDeal(db, {
        accountId: 'acc-1',
        ownerUserId: 'user-owner',
        contactId: 'contact-burst',
        contactName: 'Carlos',
        conversationId: 'conv-burst',
        conversationKind: 'direct',
      }),
    ]);

    expect(state.deals).toHaveLength(1);
    expect([r1.action, r2.action, r3.action].filter((a) => a === 'created')).toHaveLength(1);
    expect([r1.action, r2.action, r3.action].filter((a) => a === 'existing')).toHaveLength(2);
  });

  it('creates a new opportunity when previous deal is won or lost', async () => {
    const state = baseState();
    state.deals.push({
      id: 'deal-old',
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-proposal',
      contact_id: 'contact-1',
      status: 'won',
    });
    const db = createFakeDb(state);

    const res = await ensureInboundDeal(db, {
      accountId: 'acc-1',
      ownerUserId: 'user-owner',
      contactId: 'contact-1',
      contactPhone: '5511999990000',
      conversationId: 'conv-1',
      conversationKind: 'direct',
    });

    expect(res.action).toBe('created');
    expect(state.deals).toHaveLength(2);
  });

  it('ignores group messages when auto_intake_ignore_groups is true', async () => {
    const state = baseState();
    const db = createFakeDb(state);

    const res = await ensureInboundDeal(db, {
      accountId: 'acc-1',
      ownerUserId: 'user-owner',
      contactId: 'contact-grp',
      contactName: 'Grupo Vendas',
      conversationId: 'conv-grp',
      conversationKind: 'group',
    });

    expect(res).toEqual({ action: 'skipped', reason: 'group_ignored' });
    expect(state.deals).toHaveLength(0);
  });
});

describe('advanceDealOnBotReply', () => {
  it('moves deal from initial stage to bot stage without assigning a human agent', async () => {
    const state = baseState();
    state.deals.push({
      id: 'deal-1',
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-new',
      contact_id: 'contact-1',
      conversation_id: null,
      assigned_to: null,
      status: 'open',
    });
    const db = createFakeDb(state);

    const res = await advanceDealOnBotReply(db, {
      accountId: 'acc-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
    });

    expect(res).toEqual({
      action: 'advanced',
      dealIds: ['deal-1'],
      targetStageId: 'st-bot',
    });
    expect(state.deals[0]).toMatchObject({
      stage_id: 'st-bot',
      assigned_to: null,
      conversation_id: 'conv-1',
    });
  });

  it('never moves a deal back from human stage to bot stage', async () => {
    const state = baseState();
    state.deals.push({
      id: 'deal-1',
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-human',
      contact_id: 'contact-1',
      status: 'open',
    });
    const db = createFakeDb(state);

    const res = await advanceDealOnBotReply(db, {
      accountId: 'acc-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
    });

    expect(res).toEqual({ action: 'skipped', reason: 'no_eligible_deals' });
    expect(state.deals[0].stage_id).toBe('st-human');
  });
});

describe('advanceDealOnAgentReply', () => {
  it('skips when no authenticated human agentUserId is provided (e.g. external API / phone echo)', async () => {
    const state = baseState();
    state.deals.push({
      id: 'deal-1',
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-new',
      contact_id: 'contact-1',
      status: 'open',
    });
    const db = createFakeDb(state);

    const res = await advanceDealOnAgentReply(db, {
      accountId: 'acc-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      agentUserId: null,
    });

    expect(res).toEqual({ action: 'skipped', reason: 'no_human_agent' });
    expect(state.deals[0].stage_id).toBe('st-new');
  });

  it('moves an open deal from bot stage to human stage when an authenticated CRM agent replies', async () => {
    const state = baseState();
    state.deals.push({
      id: 'deal-1',
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-bot',
      contact_id: 'contact-1',
      conversation_id: null,
      assigned_to: null,
      status: 'open',
    });
    const db = createFakeDb(state);

    const res = await advanceDealOnAgentReply(db, {
      accountId: 'acc-1',
      contactId: 'contact-1',
      conversationId: 'conv-1',
      agentUserId: 'user-agent-1',
    });

    expect(res).toEqual({
      action: 'advanced',
      dealIds: ['deal-1'],
      targetStageId: 'st-human',
    });
    expect(state.deals[0]).toMatchObject({
      stage_id: 'st-human',
      assigned_to: 'prof-1',
      conversation_id: 'conv-1',
    });
  });

  it('does not regress a deal already in a later stage', async () => {
    const state = baseState();
    state.deals.push({
      id: 'deal-2',
      account_id: 'acc-1',
      pipeline_id: 'pipe-1',
      stage_id: 'st-proposal',
      contact_id: 'contact-1',
      status: 'open',
    });
    const db = createFakeDb(state);

    const res = await advanceDealOnAgentReply(db, {
      accountId: 'acc-1',
      contactId: 'contact-1',
      agentUserId: 'user-agent-1',
    });

    expect(res).toEqual({ action: 'skipped', reason: 'no_eligible_deals' });
    expect(state.deals[0].stage_id).toBe('st-proposal');
  });
});
