import { beforeEach, describe, expect, it, vi } from "vitest";

// ============================================================
// set_field — a flow writing a captured answer onto the contact.
//
// Drives the real `dispatchInboundToFlows` (the only public entry that
// reaches the advance loop) and asserts on what actually got written:
// the contact UPDATE, the custom-values upsert, or the skip + log.
// ============================================================

const h = vi.hoisted(() => ({
  state: {
    activeRuns: [] as Record<string, unknown>[],
    flows: [] as Record<string, unknown>[],
    nodes: [] as Record<string, unknown>[],
    /** custom_fields rows the executor looks up. */
    customFields: [] as Record<string, unknown>[],
    events: [] as Record<string, unknown>[],
    /** Every UPDATE / upsert, by table. */
    writes: [] as { table: string; row: Record<string, unknown> }[],
  },
}));

vi.mock("./admin-client", () => {
  function rows(table: string): Record<string, unknown>[] {
    if (table === "flow_runs") return h.state.activeRuns;
    if (table === "flows") return h.state.flows;
    if (table === "flow_nodes") return h.state.nodes;
    if (table === "custom_fields") return h.state.customFields;
    return [];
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
        h.state.writes.push({ table, row });
        return b;
      },
      upsert: (row: Record<string, unknown>) => {
        h.state.writes.push({ table, row });
        return b;
      },
      insert: (row: Record<string, unknown>) => {
        if (table === "flow_run_events") h.state.events.push(row);
        return b;
      },
      maybeSingle: async () => ({ data: rows(table)[0] ?? null, error: null }),
      single: async () => ({ data: rows(table)[0] ?? null, error: null }),
      then: (
        resolve: (r: { data: unknown[]; error: null; count: number }) => unknown,
      ) => resolve({ data: rows(table), error: null, count: 0 }),
    };
    return b;
  }

  return {
    supabaseAdmin: () => ({
      from: (t: string) => builder(t),
      rpc: () => Promise.resolve({ error: null }),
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

vi.mock("@/lib/contacts/tag-events", () => ({
  addContactTagAndDispatch: vi.fn(async () => ({ added: true })),
}));
vi.mock("@/lib/contacts/tag-write", () => ({
  removeContactTag: vi.fn(async () => {}),
}));

import { dispatchInboundToFlows } from "./engine";

const FLOW = {
  id: "flow-1",
  account_id: "acct-1",
  user_id: "u-1",
  name: "Collect then save",
  status: "active",
  trigger_type: "keyword",
  trigger_config: { keywords: ["cadastro"] },
  entry_node_id: "start",
  fallback_policy: {},
  execution_count: 0,
  last_executed_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

/** A flow whose only job is: capture on collect_input, then set_field. */
function flowWith(setFieldConfig: Record<string, unknown>): Record<string, unknown>[] {
  return [
    { id: "n1", node_key: "start", node_type: "start", config: { next_node_key: "ask" } },
    {
      id: "n2",
      node_key: "ask",
      node_type: "collect_input",
      config: {
        prompt_text: "Qual seu nome?",
        var_key: "nome",
        next_node_key: "save",
      },
    },
    {
      id: "n3",
      node_key: "save",
      node_type: "set_field",
      config: { ...setFieldConfig, next_node_key: "done" },
    },
    { id: "n4", node_key: "done", node_type: "end", config: {} },
  ];
}

/** The active run sitting on `ask`, waiting for the customer's reply. */
const ACTIVE_RUN = {
  id: "run-1",
  flow_id: "flow-1",
  account_id: "acct-1",
  user_id: "u-1",
  contact_id: "ct-1",
  conversation_id: "cv-1",
  status: "active",
  current_node_key: "ask",
  transition_seq: 0,
  vars: {},
  reprompt_count: 0,
  started_at: new Date().toISOString(),
  last_advanced_at: new Date().toISOString(),
  ended_at: null,
  end_reason: null,
};

function reply(text: string) {
  return dispatchInboundToFlows({
    accountId: "acct-1",
    userId: "u-1",
    contactId: "ct-1",
    conversationId: "cv-1",
    message: { kind: "text", text, meta_message_id: `m-${text}` },
    isFirstInboundMessage: false,
  });
}

const writeTo = (table: string) => h.state.writes.filter((w) => w.table === table);
const errors = () => h.state.events.filter((e) => e.event_type === "error");

beforeEach(() => {
  h.state.activeRuns = [{ ...ACTIVE_RUN }];
  h.state.flows = [FLOW];
  h.state.customFields = [];
  h.state.writes = [];
  h.state.events = [];
});

describe("set_field", () => {
  it("writes a captured answer to a builtin contact column", async () => {
    h.state.nodes = flowWith({
      field_target: "builtin",
      field_key: "name",
      value: "{{vars.nome}}",
    });

    await reply("Maria Silva");

    const contactWrites = writeTo("contacts");
    expect(contactWrites).toHaveLength(1);
    expect(contactWrites[0].row).toMatchObject({ name: "Maria Silva" });
    expect(writeTo("contact_custom_values")).toHaveLength(0);
  });

  it("interpolates literal text around the variable", async () => {
    h.state.nodes = flowWith({
      field_target: "builtin",
      field_key: "company",
      value: "Cliente: {{vars.nome}}",
    });

    await reply("Ana");

    expect(writeTo("contacts")[0].row).toMatchObject({
      company: "Cliente: Ana",
    });
  });

  it("upserts a custom field, scoped to the account", async () => {
    h.state.customFields = [
      {
        id: "cf-1",
        account_id: "acct-1",
        field_name: "Nome",
        field_type: "text",
        field_options: null,
        is_required: false,
      },
    ];
    h.state.nodes = flowWith({
      field_target: "custom",
      field_key: "cf-1",
      value: "{{vars.nome}}",
    });

    await reply("João");

    const upserts = writeTo("contact_custom_values");
    expect(upserts).toHaveLength(1);
    expect(upserts[0].row).toMatchObject({
      contact_id: "ct-1",
      custom_field_id: "cf-1",
      value: "João",
    });
  });

  it("normalises a number field instead of writing raw text", async () => {
    h.state.customFields = [
      {
        id: "cf-2",
        account_id: "acct-1",
        field_name: "Idade",
        field_type: "number",
        field_options: null,
        is_required: false,
      },
    ];
    h.state.nodes = flowWith({
      field_target: "custom",
      field_key: "cf-2",
      value: "{{vars.nome}}",
    });

    // "42" normalises; the field_type is what makes it a number write.
    await reply("42");
    expect(writeTo("contact_custom_values")[0].row).toMatchObject({
      value: "42",
    });
  });

  it("skips the write when the value fails the field's own rules", async () => {
    h.state.customFields = [
      {
        id: "cf-3",
        account_id: "acct-1",
        field_name: "Idade",
        field_type: "number",
        field_options: null,
        is_required: false,
      },
    ];
    h.state.nodes = flowWith({
      field_target: "custom",
      field_key: "cf-3",
      value: "{{vars.nome}}",
    });

    await reply("não sei");

    expect(writeTo("contact_custom_values")).toHaveLength(0);
    expect(
      errors().some(
        (e) =>
          (e.payload as Record<string, unknown>)?.reason === "set_field_invalid",
      ),
    ).toBe(true);
  });

  it("refuses a custom field from another account", async () => {
    h.state.customFields = []; // scoped lookup finds nothing
    h.state.nodes = flowWith({
      field_target: "custom",
      field_key: "cf-foreign",
      value: "x",
    });

    await reply("qualquer");

    expect(writeTo("contact_custom_values")).toHaveLength(0);
    expect(
      errors().some(
        (e) =>
          (e.payload as Record<string, unknown>)?.reason ===
          "set_field_unknown_field",
      ),
    ).toBe(true);
  });

  it("refuses a builtin column outside the writable allowlist", async () => {
    h.state.nodes = flowWith({
      field_target: "builtin",
      field_key: "phone",
      value: "11999999999",
    });

    await reply("x");

    expect(writeTo("contacts")).toHaveLength(0);
    expect(
      errors().some(
        (e) =>
          (e.payload as Record<string, unknown>)?.reason ===
          "set_field_not_writable",
      ),
    ).toBe(true);
  });

  it("keeps advancing when the write fails, instead of stranding the run", async () => {
    h.state.nodes = flowWith({
      field_target: "builtin",
      field_key: "name",
      value: "{{vars.nome}}",
    });
    // No custom field rows and a bad column: the node logs and moves on.
    h.state.nodes = flowWith({
      field_target: "builtin",
      field_key: "not_a_column",
      value: "x",
    });

    const result = await reply("Oi");

    // The run reached `end`, so the failure didn't stop the flow.
    expect(result.consumed).toBe(true);
    expect(h.state.events.some((e) => e.node_key === "done")).toBe(true);
  });
});
