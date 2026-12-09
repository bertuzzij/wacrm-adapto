import { beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================
// Manual flow run (the inbox "send a flow" case).
//
// Drives the real `startManualFlowRun` against a fake Supabase so the
// assertions are about what actually got written — an inserted run,
// the `started` event payload, a refusal — not about a helper's
// return value.
// ============================================================

const h = vi.hoisted(() => ({
  state: {
    flows: [] as Record<string, unknown>[],
    contacts: [] as Record<string, unknown>[],
    conversations: [] as Record<string, unknown>[],
    nodes: [] as Record<string, unknown>[],
    activeRuns: [] as Record<string, unknown>[],
    inserted: [] as { table: string; row: Record<string, unknown> }[],
    insertedRun: null as Record<string, unknown> | null,
    events: [] as Record<string, unknown>[],
    updates: [] as { table: string; row: Record<string, unknown> }[],
    rpcCalls: [] as string[],
  },
}));

vi.mock("./admin-client", () => {
  function rows(table: string): Record<string, unknown>[] {
    if (table === "flows") return h.state.flows;
    if (table === "contacts") return h.state.contacts;
    if (table === "conversations") return h.state.conversations;
    if (table === "flow_nodes") return h.state.nodes;
    if (table === "flow_runs") return h.state.activeRuns;
    return h.state.events;
  }

  function builder(table: string) {
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      is: () => b,
      in: () => b,
      filter: () => b,
      order: () => b,
      limit: () => b,
      update: (row: Record<string, unknown>) => {
        h.state.updates.push({ table, row });
        return b;
      },
      insert: (row: Record<string, unknown>) => {
        h.state.inserted.push({ table, row });
        if (table === "flow_runs") {
          h.state.insertedRun = {
            id: "run-manual",
            vars: {},
            reprompt_count: 0,
            transition_seq: 0,
            ...row,
          };
        }
        if (table === "flow_run_events") h.state.events.push(row);
        return b;
      },
      maybeSingle: async () => ({
        data:
          table === "flow_runs"
            ? h.state.insertedRun
            : (rows(table)[0] ?? null),
        error: null,
      }),
      single: async () => ({ data: rows(table)[0] ?? null, error: null }),
      then: (
        resolve: (r: {
          data: unknown[];
          error: null;
          count: number;
        }) => unknown,
      ) => resolve({ data: rows(table), error: null, count: 0 }),
    };
    return b;
  }

  return {
    supabaseAdmin: () => ({
      from: (t: string) => builder(t),
      rpc: (name: string) => {
        h.state.rpcCalls.push(name);
        return Promise.resolve({ error: null });
      },
    }),
  };
});

vi.mock("./meta-send", () => ({
  engineSendText: vi.fn(async () => ({ whatsapp_message_id: "wamid.1" })),
  engineSendMedia: vi.fn(async () => ({ whatsapp_message_id: "wamid.2" })),
  engineSendInteractiveButtons: vi.fn(async () => ({
    whatsapp_message_id: "wamid.3",
  })),
  engineSendInteractiveList: vi.fn(async () => ({
    whatsapp_message_id: "wamid.4",
  })),
}));

import { startManualFlowRun } from "./engine";
import { engineSendMedia } from "./meta-send";

const FLOW = {
  id: "flow-1",
  account_id: "acct-1",
  user_id: "flow-author",
  name: "Content package",
  status: "active",
  trigger_type: "manual",
  trigger_config: {},
  entry_node_id: "start",
  fallback_policy: {},
  execution_count: 0,
  last_executed_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const NODES = [
  {
    id: "n1",
    flow_id: "flow-1",
    node_key: "start",
    node_type: "start",
    config: { next_node_key: "voice" },
  },
  {
    id: "n2",
    flow_id: "flow-1",
    node_key: "voice",
    node_type: "send_media",
    config: {
      media_type: "audio",
      media_url: "https://cdn.example/intro.ogg",
      next_node_key: "end",
    },
  },
  {
    id: "n3",
    flow_id: "flow-1",
    node_key: "end",
    node_type: "end",
    config: {},
  },
];

function run(overrides: Partial<Parameters<typeof startManualFlowRun>[0]> = {}) {
  return startManualFlowRun({
    flowId: "flow-1",
    accountId: "acct-1",
    userId: "agent-1",
    contactId: "ct-1",
    conversationId: "cv-1",
    ...overrides,
  });
}

const startedEvents = () =>
  h.state.events.filter((e) => e.event_type === "started");

beforeEach(() => {
  h.state.flows = [FLOW];
  h.state.contacts = [{ id: "ct-1", account_id: "acct-1" }];
  h.state.conversations = [
    { id: "cv-1", account_id: "acct-1", contact_id: "ct-1" },
  ];
  h.state.nodes = NODES;
  h.state.activeRuns = [];
  h.state.inserted = [];
  h.state.insertedRun = null;
  h.state.events = [];
  h.state.updates = [];
  h.state.rpcCalls = [];
  vi.mocked(engineSendMedia).mockClear();
});

describe("startManualFlowRun", () => {
  it("starts a run and records who fired it", async () => {
    const result = await run();

    expect(result.outcome).toBe("completed");
    expect(result.flow_run_id).toBe("run-manual");

    const insert = h.state.inserted.find((i) => i.table === "flow_runs");
    expect(insert?.row).toMatchObject({
      flow_id: "flow-1",
      account_id: "acct-1",
      // Audit column keeps the flow's author, not the clicking agent.
      user_id: "flow-author",
      contact_id: "ct-1",
      conversation_id: "cv-1",
      current_node_key: "start",
    });

    expect(startedEvents()[0]?.payload).toMatchObject({
      trigger_type: "manual",
      trigger_source: "manual",
      started_by: "agent-1",
    });
    // Synthetic id, recognisable and never a real wamid.
    const payload = startedEvents()[0]?.payload as
      | Record<string, unknown>
      | undefined;
    expect(String(payload?.meta_message_id)).toMatch(/^manual:/);

    // The package actually sent the voice note.
    expect(engineSendMedia).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "audio", link: "https://cdn.example/intro.ogg" }),
    );
    expect(h.state.rpcCalls).toContain("increment_flow_execution_count");
  });

  it("refuses when the contact already has an active run", async () => {
    h.state.activeRuns = [{ id: "run-live", flow_id: "flow-9", status: "active" }];

    const result = await run();

    expect(result.outcome).toBe("run_in_progress");
    expect(h.state.inserted).toHaveLength(0);
  });

  it("refuses a first-inbound flow, whose semantics are already spent", async () => {
    h.state.flows = [{ ...FLOW, trigger_type: "first_inbound_message" }];

    expect((await run()).outcome).toBe("not_runnable");
    expect(h.state.inserted).toHaveLength(0);
  });

  it("refuses an inactive flow", async () => {
    h.state.flows = [{ ...FLOW, status: "draft" }];

    expect((await run()).outcome).toBe("not_runnable");
    expect(h.state.inserted).toHaveLength(0);
  });

  it("refuses a flow with no entry node", async () => {
    h.state.flows = [{ ...FLOW, entry_node_id: null }];

    expect((await run()).outcome).toBe("not_runnable");
  });

  it("refuses a contact from another account", async () => {
    h.state.contacts = [];

    expect((await run()).outcome).toBe("not_runnable");
    expect(h.state.inserted).toHaveLength(0);
  });

  it("refuses a conversation from another account", async () => {
    h.state.conversations = [];

    expect((await run()).outcome).toBe("not_runnable");
    expect(h.state.inserted).toHaveLength(0);
  });

  it("runs a keyword flow too — a click is an explicit instruction", async () => {
    h.state.flows = [
      { ...FLOW, trigger_type: "keyword", trigger_config: { keywords: ["preço"] } },
    ];

    expect((await run()).outcome).toBe("completed");
    expect(h.state.inserted.find((i) => i.table === "flow_runs")).toBeTruthy();
  });
});
