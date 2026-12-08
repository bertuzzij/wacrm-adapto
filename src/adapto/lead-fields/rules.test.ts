import { describe, expect, it } from "vitest";
import {
  buildPanelGroups,
  compareLeadFields,
  computeCompletion,
  formatFieldValueForDisplay,
  groupFieldsBySection,
  isEmptyValue,
  normalizeFieldType,
  normalizeMoney,
  parseMultiValue,
  planSingleFieldWrite,
  sanitizeChoices,
  selectVisibleFields,
  serializeMultiValue,
  validateFieldValue,
} from "./rules";
import type { LeadField } from "./types";

function field(overrides: Partial<LeadField> = {}): LeadField {
  return {
    id: "f1",
    account_id: "a1",
    user_id: "u1",
    field_name: "Campo",
    field_type: "text",
    field_options: null,
    section: null,
    sort_order: 0,
    is_required: false,
    is_active: true,
    show_in_inbox: true,
    placeholder: null,
    help_text: null,
    applies_to: "contact",
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("lead-fields rules", () => {
  describe("normalizeFieldType", () => {
    it("keeps known types", () => {
      expect(normalizeFieldType("date")).toBe("date");
      expect(normalizeFieldType("select")).toBe("select");
    });

    it("falls back to text for unknown or missing types", () => {
      expect(normalizeFieldType(undefined)).toBe("text");
      expect(normalizeFieldType(null)).toBe("text");
      expect(normalizeFieldType("file")).toBe("text");
      expect(normalizeFieldType(42)).toBe("text");
    });
  });

  describe("sanitizeChoices", () => {
    it("drops blanks and dedupes by value", () => {
      expect(
        sanitizeChoices([
          { value: "botox", label: "Botox" },
          { value: "botox", label: "Botox duplicado" },
          { value: "", label: "" },
          { label: "Só rótulo" },
        ]),
      ).toEqual([
        { value: "botox", label: "Botox" },
        { value: "Só rótulo", label: "Só rótulo" },
      ]);
    });

    it("returns null when nothing survives", () => {
      expect(sanitizeChoices([])).toBeNull();
      expect(sanitizeChoices("nope")).toBeNull();
      expect(sanitizeChoices([{ label: "   " }])).toBeNull();
    });
  });

  describe("compareLeadFields", () => {
    it("orders by sort_order then name", () => {
      const a = field({ id: "a", field_name: "Zebra", sort_order: 1 });
      const b = field({ id: "b", field_name: "Abelha", sort_order: 1 });
      const c = field({ id: "c", field_name: "Mula", sort_order: 0 });
      expect([a, b, c].sort(compareLeadFields).map((f) => f.id)).toEqual([
        "c",
        "b",
        "a",
      ]);
    });
  });

  describe("selectVisibleFields", () => {
    it("hides archived, other scopes and inbox-hidden fields", () => {
      const visible = field({ id: "v" });
      const archived = field({ id: "arch", is_active: false });
      const dealScope = field({ id: "deal", applies_to: "deal" });
      const hidden = field({ id: "hidden", show_in_inbox: false });

      expect(
        selectVisibleFields([visible, archived, dealScope, hidden]).map((f) => f.id),
      ).toEqual(["v"]);
    });

    it("can include inbox-hidden fields for the admin editor", () => {
      const hidden = field({ id: "hidden", show_in_inbox: false });
      expect(
        selectVisibleFields([hidden], { includeHidden: true }).map((f) => f.id),
      ).toEqual(["hidden"]);
    });

    it("treats a null applies_to as contact", () => {
      const legacy = field({ id: "legacy", applies_to: null as unknown as string });
      expect(selectVisibleFields([legacy]).map((f) => f.id)).toEqual(["legacy"]);
    });
  });

  describe("groupFieldsBySection", () => {
    it("puts the sectionless group first, preserving order within", () => {
      const groups = groupFieldsBySection([
        field({ id: "1", field_name: "A", section: "Financeiro", sort_order: 3 }),
        field({ id: "2", field_name: "B", section: null, sort_order: 1 }),
        field({ id: "3", field_name: "C", section: "Qualificação", sort_order: 2 }),
        field({ id: "4", field_name: "D", section: "Financeiro", sort_order: 4 }),
      ]);

      expect(groups.map((g) => g.section)).toEqual([
        null,
        "Qualificação",
        "Financeiro",
      ]);
      expect(groups[0].fields.map((f) => f.id)).toEqual(["2"]);
      expect(groups[1].fields.map((f) => f.id)).toEqual(["3"]);
      expect(groups[2].fields.map((f) => f.id)).toEqual(["1", "4"]);
    });

    it("treats whitespace-only sections as no section", () => {
      const groups = groupFieldsBySection([field({ section: "   " })]);
      expect(groups[0].section).toBeNull();
    });
  });

  describe("validateFieldValue", () => {
    it("enforces required on empty input", () => {
      const res = validateFieldValue(
        { field_type: "text", is_required: true },
        "  ",
      );
      expect(res).toEqual({ ok: false, reason: "required" });
    });

    it("allows empty when optional", () => {
      expect(
        validateFieldValue({ field_type: "text", is_required: false }, ""),
      ).toEqual({ ok: true, value: "" });
    });

    it("normalizes decimal numbers with comma", () => {
      expect(
        validateFieldValue({ field_type: "number", is_required: false }, "3,5"),
      ).toEqual({ ok: true, value: "3.5" });
    });

    it("rejects garbage numbers", () => {
      expect(
        validateFieldValue({ field_type: "number", is_required: false }, "abc"),
      ).toEqual({ ok: false, reason: "number" });
    });

    it("normalizes brazilian money", () => {
      expect(
        validateFieldValue({ field_type: "money", is_required: false }, "R$ 1.500,50"),
      ).toEqual({ ok: true, value: "1500.50" });
    });

    it("rejects an impossible date", () => {
      expect(
        validateFieldValue({ field_type: "date", is_required: false }, "2026-02-31"),
      ).toEqual({ ok: false, reason: "date" });
    });

    it("accepts a real date", () => {
      expect(
        validateFieldValue({ field_type: "date", is_required: false }, "2026-12-07"),
      ).toEqual({ ok: true, value: "2026-12-07" });
    });

    it("accepts datetime-local values", () => {
      expect(
        validateFieldValue(
          { field_type: "datetime", is_required: false },
          "2026-12-07T10:45",
        ),
      ).toEqual({ ok: true, value: "2026-12-07T10:45" });
    });

    it("rejects a malformed email", () => {
      expect(
        validateFieldValue({ field_type: "email", is_required: false }, "maria@"),
      ).toEqual({ ok: false, reason: "email" });
    });

    it("adds https to a bare url", () => {
      expect(
        validateFieldValue({ field_type: "url", is_required: false }, "site.com.br"),
      ).toEqual({ ok: true, value: "https://site.com.br" });
    });

    it("only accepts values that exist in the select choices", () => {
      const options = {
        choices: [
          { value: "botox", label: "Botox" },
          { value: "rino", label: "Rinoplastia" },
        ],
      };
      expect(
        validateFieldValue(
          { field_type: "select", is_required: false, field_options: options },
          "rino",
        ),
      ).toEqual({ ok: true, value: "rino" });
      expect(
        validateFieldValue(
          { field_type: "select", is_required: false, field_options: options },
          "outro",
        ),
      ).toEqual({ ok: false, reason: "choice" });
    });

    it("does not trap the agent in a select with no choices yet", () => {
      expect(
        validateFieldValue({ field_type: "select", is_required: false }, "digitado"),
      ).toEqual({ ok: true, value: "digitado" });
    });

    it("keeps multiselect values that still exist", () => {
      const options = {
        choices: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
      };
      const res = validateFieldValue(
        { field_type: "multiselect", is_required: false, field_options: options },
        JSON.stringify(["a", "removida"]),
      );
      expect(res).toEqual({ ok: true, value: JSON.stringify(["a"]) });
    });
  });

  describe("normalizeMoney", () => {
    it("handles thousands separators in both conventions", () => {
      expect(normalizeMoney("1.500,00")).toBe("1500.00");
      expect(normalizeMoney("1,500.00")).toBe("1500.00");
      expect(normalizeMoney("1500")).toBe("1500");
      expect(normalizeMoney("1,500")).toBe("1500");
      expect(normalizeMoney("12,5")).toBe("12.5");
    });

    it("returns null for no digits", () => {
      expect(normalizeMoney("R$")).toBeNull();
    });
  });

  describe("multiselect helpers", () => {
    it("tolerates invalid json as a single value", () => {
      expect(parseMultiValue("botox")).toEqual(["botox"]);
      expect(parseMultiValue("")).toEqual([]);
      expect(parseMultiValue('["a","a","b"]')).toEqual(["a", "a", "b"]);
    });

    it("serializes a deduped list", () => {
      expect(serializeMultiValue(["a", "a", " b "])).toBe('["a","b"]');
      expect(serializeMultiValue([])).toBe("");
    });
  });

  describe("computeCompletion", () => {
    it("counts filled fields and lists missing required names", () => {
      const fields = [
        field({ id: "a", field_name: "Procedimento", is_required: true }),
        field({ id: "b", field_name: "CPF" }),
        field({ id: "c", field_name: "Sinal", is_required: true }),
      ];
      expect(
        computeCompletion(fields, { a: "Botox", c: "  " }),
      ).toEqual({ filled: 1, total: 3, missingRequired: ["Sinal"] });
    });

    it("treats an unchecked checkbox as empty", () => {
      const fields = [field({ id: "a", field_type: "checkbox" })];
      expect(computeCompletion(fields, { a: "" }).filled).toBe(0);
      expect(computeCompletion(fields, { a: "true" }).filled).toBe(1);
    });

    it("treats an empty multiselect as empty", () => {
      const fields = [field({ id: "a", field_type: "multiselect" })];
      expect(computeCompletion(fields, { a: "[]" }).filled).toBe(0);
      expect(computeCompletion(fields, { a: '["x"]' }).filled).toBe(1);
    });
  });

  describe("isEmptyValue", () => {
    it("recognises blank values per type", () => {
      expect(isEmptyValue("text", "   ")).toBe(true);
      expect(isEmptyValue("multiselect", "[]")).toBe(true);
      expect(isEmptyValue("checkbox", "false")).toBe(false);
      expect(isEmptyValue("date", "2026-01-01")).toBe(false);
    });
  });

  describe("planSingleFieldWrite", () => {
    it("upserts a non-empty value", () => {
      expect(planSingleFieldWrite("c1", "f1", "  Botox ")).toEqual({
        upserts: [{ contact_id: "c1", custom_field_id: "f1", value: "Botox" }],
        clearedFieldIds: [],
      });
    });

    it("clears a blanked value", () => {
      expect(planSingleFieldWrite("c1", "f1", "   ")).toEqual({
        upserts: [],
        clearedFieldIds: ["f1"],
      });
    });
  });

  describe("buildPanelGroups", () => {
    it("filters and groups in one pass", () => {
      const groups = buildPanelGroups([
        field({ id: "1", is_active: false }),
        field({ id: "2", section: "Financeiro", sort_order: 2 }),
        field({ id: "3", sort_order: 1 }),
      ]);
      expect(groups.map((g) => g.section)).toEqual([null, "Financeiro"]);
      expect(groups.flatMap((g) => g.fields.map((f) => f.id))).toEqual(["3", "2"]);
    });
  });

  describe("formatFieldValueForDisplay", () => {
    it("maps choice values to their labels", () => {
      const options = { choices: [{ value: "botox", label: "Botox" }] };
      expect(
        formatFieldValueForDisplay({ field_type: "select", field_options: options }, "botox"),
      ).toBe("Botox");
      expect(
        formatFieldValueForDisplay(
          { field_type: "multiselect", field_options: options },
          '["botox"]',
        ),
      ).toBe("Botox");
    });

    it("renders checkbox and blanks", () => {
      expect(formatFieldValueForDisplay({ field_type: "checkbox" }, "true")).toBe("Sim");
      expect(formatFieldValueForDisplay({ field_type: "checkbox" }, "false")).toBe("Não");
      expect(formatFieldValueForDisplay({ field_type: "text" }, "  ")).toBe("");
    });
  });
});
