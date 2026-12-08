/**
 * Regras puras de "Dados do lead".
 *
 * Sem I/O, sem React, sem Supabase — 100% testável offline. Tudo o
 * que decide *o que mostrar*, *em que ordem* e *o que é um valor
 * válido* mora aqui; os componentes só desenham.
 */

import {
  LEAD_FIELD_SCOPES,
  LEAD_FIELD_TYPES,
  type LeadField,
  type LeadFieldCompletion,
  type LeadFieldGroup,
  type LeadFieldScope,
  type LeadFieldType,
  type LeadFieldValues,
} from "./types";

export const FIELD_NAME_MAX = 80;
export const SECTION_NAME_MAX = 60;
export const PLACEHOLDER_MAX = 120;
export const HELP_TEXT_MAX = 240;
export const MAX_CHOICES = 60;
export const CHOICE_LABEL_MAX = 80;
export const TEXT_VALUE_MAX = 2000;

/** Textos exibidos no seletor de tipo, na ordem em que aparecem. */
export const FIELD_TYPE_LABELS: Record<LeadFieldType, string> = {
  text: "Texto curto",
  textarea: "Texto longo",
  number: "Número",
  money: "Moeda",
  date: "Data",
  datetime: "Data e hora",
  select: "Lista de opções",
  multiselect: "Múltipla escolha",
  checkbox: "Sim/Não",
  phone: "Telefone",
  email: "E-mail",
  url: "Link",
};

/** Tipos que carregam uma lista de opções editável pelo admin. */
export const CHOICE_TYPES: readonly LeadFieldType[] = ["select", "multiselect"];

export function isLeadFieldType(raw: unknown): raw is LeadFieldType {
  return (
    typeof raw === "string" &&
    (LEAD_FIELD_TYPES as readonly string[]).includes(raw)
  );
}

export function isLeadFieldScope(raw: unknown): raw is LeadFieldScope {
  return (
    typeof raw === "string" &&
    (LEAD_FIELD_SCOPES as readonly string[]).includes(raw)
  );
}

/**
 * Coerção tolerante: o banco é do upstream e nenhum CHECK impede um
 * `field_type` desconhecido. Qualquer valor estranho cai em "texto
 * curto" — melhor um campo editável do que um painel em branco.
 */
export function normalizeFieldType(raw: unknown): LeadFieldType {
  return isLeadFieldType(raw) ? raw : "text";
}

export function needsChoices(fieldType: unknown): boolean {
  return CHOICE_TYPES.includes(normalizeFieldType(fieldType));
}

/**
 * Sanitiza a lista de opções vinda do JSONB. Descarta entradas sem
 * rótulo, deduplica por `value` e respeita o teto. Devolve `null`
 * quando não sobra nada, para que a coluna não guarde `{choices: []}`.
 */
export function sanitizeChoices(raw: unknown): { value: string; label: string }[] | null {
  if (!Array.isArray(raw)) return null;

  const seen = new Set<string>();
  const out: { value: string; label: string }[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const labelRaw = typeof record.label === "string" ? record.label : "";
    const valueRaw = typeof record.value === "string" ? record.value : labelRaw;
    const label = labelRaw.trim().slice(0, CHOICE_LABEL_MAX);
    const value = valueRaw.trim().slice(0, CHOICE_LABEL_MAX);
    if (!label || !value) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label });
    if (out.length >= MAX_CHOICES) break;
  }

  return out.length > 0 ? out : null;
}

/** Lê `field_options.choices` de uma linha do banco. */
export function readChoices(field: { field_options?: LeadField["field_options"] }): {
  value: string;
  label: string;
}[] {
  return sanitizeChoices(field.field_options?.choices) ?? [];
}

// ============================================================
// ORDENAÇÃO E AGRUPAMENTO
// ============================================================

/**
 * Ordem de exibição: `sort_order` e, no empate, nome.
 *
 * O desempate por nome não é cosmético: o `sort_order` nasce 0 em
 * todo campo criado antes da migration 096, e a migration normaliza
 * a ordem atual. Empates novos (dois campos criados no mesmo
 * segundo) precisam cair num critério estável, senão a lista
 * "dança" entre renders.
 */
export function compareLeadFields(
  a: Pick<LeadField, "sort_order" | "field_name">,
  b: Pick<LeadField, "sort_order" | "field_name">,
): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return a.field_name.localeCompare(b.field_name, "pt-BR");
}

/**
 * Campos que o painel deve mostrar: ativos, escopo de contato e
 * visíveis na Inbox. Um campo arquivado OU escondido da Inbox some —
 * é o filtro que impede a promessa de "arquivar some da tela" de
 * virar só uma coluna no banco.
 */
export function selectVisibleFields(
  fields: readonly LeadField[],
  opts: { scope?: LeadFieldScope; includeHidden?: boolean } = {},
): LeadField[] {
  const scope = opts.scope ?? "contact";
  return fields
    .filter((f) => f.is_active !== false)
    .filter((f) => (f.applies_to ?? "contact") === scope)
    .filter((f) => opts.includeHidden || f.show_in_inbox !== false)
    .slice()
    .sort(compareLeadFields);
}

/**
 * Agrupa por seção preservando a ordem: campos sem seção primeiro
 * (é onde o admin põe o que todo mundo preenche), depois as seções
 * na ordem em que o primeiro campo de cada uma aparece — que é a
 * ordem de `sort_order` no catálogo.
 */
export function groupFieldsBySection(
  fields: readonly LeadField[],
): LeadFieldGroup[] {
  const groups: LeadFieldGroup[] = [];
  const bySection = new Map<string | null, LeadFieldGroup>();

  for (const field of fields.slice().sort(compareLeadFields)) {
    const raw = field.section?.trim() ?? "";
    const key = raw === "" ? null : raw;
    let group = bySection.get(key);
    if (!group) {
      group = { section: key, fields: [] };
      bySection.set(key, group);
      groups.push(group);
    }
    group.fields.push(field);
  }

  // Sem seção sempre em primeiro, independentemente da posição em
  // que apareceu — um grupo "Sem seção" no meio da lista confunde.
  return groups.sort((a, b) => {
    if (a.section === null && b.section !== null) return -1;
    if (b.section === null && a.section !== null) return 1;
    return 0;
  });
}

// ============================================================
// VALORES
// ============================================================

/** Um valor é "vazio" quando não há conteúdo real a exibir. */
export function isEmptyValue(fieldType: unknown, raw: unknown): boolean {
  const type = normalizeFieldType(fieldType);

  // Sim/Não: só grava algo quando marcado, então qualquer string
  // não vazia conta como preenchido.
  if (type === "checkbox") {
    return raw === undefined || raw === null || String(raw).trim() === "";
  }

  // Múltipla escolha: guarda JSON de um array.
  if (type === "multiselect") {
    const list = parseMultiValue(raw);
    return list.length === 0;
  }

  return raw === undefined || raw === null || String(raw).trim() === "";
}

/** Lê o valor de múltipla escolha, tolerando JSON inválido. */
export function parseMultiValue(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string");
  if (typeof raw !== "string" || raw.trim() === "") return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    // Valor legado/estranho: trata como item único em vez de sumir
    // com o dado do agente.
    return [raw];
  }
}

export function serializeMultiValue(values: readonly string[]): string {
  const unique = Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));
  return unique.length === 0 ? "" : JSON.stringify(unique);
}

export type LeadFieldValidation =
  | { ok: true; value: string }
  | { ok: false; reason: "required" | "number" | "money" | "date" | "datetime" | "email" | "url" | "choice" | "too_long" };

/**
 * Valida e normaliza o valor digitado, por tipo.
 *
 * Devolve a string que deve ir para `contact_custom_values.value`
 * (string vazia = apagar a linha). Nunca lança: o chamador só
 * precisa mostrar `reason`.
 */
export function validateFieldValue(
  field: {
    field_type?: LeadField["field_type"];
    is_required?: boolean;
    field_options?: LeadField["field_options"];
  },
  raw: unknown,
): LeadFieldValidation {
  const type = normalizeFieldType(field.field_type);
  const required = field.is_required === true;

  if (type === "multiselect") {
    const list = parseMultiValue(raw);
    if (required && list.length === 0) return { ok: false, reason: "required" };
    const allowed = new Set(readChoices(field).map((c) => c.value));
    const filtered = allowed.size > 0 ? list.filter((v) => allowed.has(v)) : list;
    return { ok: true, value: serializeMultiValue(filtered) };
  }

  const text = raw === undefined || raw === null ? "" : String(raw).trim();

  if (text === "") {
    return required ? { ok: false, reason: "required" } : { ok: true, value: "" };
  }

  if (text.length > TEXT_VALUE_MAX) return { ok: false, reason: "too_long" };

  switch (type) {
    case "number": {
      const normalized = text.replace(/\s/g, "").replace(",", ".");
      if (!/^-?\d+(\.\d+)?$/.test(normalized)) return { ok: false, reason: "number" };
      return { ok: true, value: normalized };
    }
    case "money": {
      // Aceita "1.500,00", "1500,00", "1,500.00" e "1500".
      const normalized = normalizeMoney(text);
      if (normalized === null) return { ok: false, reason: "money" };
      return { ok: true, value: normalized };
    }
    case "date":
      return isIsoDate(text)
        ? { ok: true, value: text }
        : { ok: false, reason: "date" };
    case "datetime":
      return isIsoDateTime(text)
        ? { ok: true, value: text }
        : { ok: false, reason: "datetime" };
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
        ? { ok: true, value: text }
        : { ok: false, reason: "email" };
    case "url":
      return normalizeUrl(text);
    case "select": {
      const choices = readChoices(field);
      // Sem opções cadastradas o admin ainda está montando o campo:
      // aceitar texto livre evita bloquear o agente sem saída.
      if (choices.length === 0) return { ok: true, value: text };
      return choices.some((c) => c.value === text)
        ? { ok: true, value: text }
        : { ok: false, reason: "choice" };
    }
    case "checkbox":
      return { ok: true, value: text === "true" || text === "1" ? "true" : "false" };
    case "phone":
      // Só valida comprimento: formatos variam por país e um número
      // "inválido" aqui geralmente é um número estrangeiro legítimo.
      return { ok: true, value: text };
    default:
      return { ok: true, value: text };
  }
}

/**
 * Normaliza moeda para um decimal com ponto ("1500.00"), que é o que
 * o `formatCurrency` do app espera. Devolve `null` quando não dá
 * para interpretar com segurança.
 */
export function normalizeMoney(raw: string): string | null {
  const cleaned = raw.replace(/[^\d.,-]/g, "");
  if (cleaned === "") return null;

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");

  let decimalSep: "." | "," | null = null;
  if (lastComma > -1 && lastDot > -1) {
    // Ambos presentes: o que vem por último é o separador decimal.
    decimalSep = lastComma > lastDot ? "," : ".";
  } else if (lastComma > -1) {
    // "1,500" com 3 casas é milhar; "1,50" é decimal.
    const decimals = cleaned.length - lastComma - 1;
    decimalSep = decimals === 3 ? null : ",";
  } else if (lastDot > -1) {
    const decimals = cleaned.length - lastDot - 1;
    decimalSep = decimals === 3 ? null : ".";
  }

  let normalized = cleaned;
  if (decimalSep === ",") normalized = cleaned.replace(/\./g, "").replace(",", ".");
  else if (decimalSep === ".") normalized = cleaned.replace(/,/g, "");
  else normalized = cleaned.replace(/[.,]/g, "");

  return /^-?\d+(\.\d+)?$/.test(normalized) ? normalized : null;
}

export function isIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

/**
 * Aceita "YYYY-MM-DDTHH:mm" (valor de `<input type="datetime-local">`)
 * e devolve como está. O componente decide o timezone ao exibir.
 */
export function isIsoDateTime(raw: string): boolean {
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(:\d{2})?$/);
  if (!match) return false;
  if (!isIsoDate(match[1])) return false;
  const hh = Number(match[2]);
  const mm = Number(match[3]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

function normalizeUrl(text: string): LeadFieldValidation {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    ? text
    : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname.includes(".")) return { ok: false, reason: "url" };
    return { ok: true, value: withScheme };
  } catch {
    return { ok: false, reason: "url" };
  }
}

/**
 * Progresso de preenchimento do painel. `total` conta só os campos
 * visíveis, para que o agente não veja "3 de 12" quando 9 estão
 * escondidos da Inbox.
 */
export function computeCompletion(
  fields: readonly LeadField[],
  values: LeadFieldValues,
): LeadFieldCompletion {
  let filled = 0;
  const missingRequired: string[] = [];

  for (const field of fields) {
    const empty = isEmptyValue(field.field_type, values[field.id]);
    if (!empty) filled += 1;
    else if (field.is_required) missingRequired.push(field.field_name);
  }

  return { filled, total: fields.length, missingRequired };
}

// ============================================================
// PLANO DE ESCRITA
// ============================================================

export interface LeadValueRow {
  contact_id: string;
  custom_field_id: string;
  value: string;
}

export interface LeadValueWritePlan {
  upserts: LeadValueRow[];
  clearedFieldIds: string[];
}

/**
 * Decide o que gravar para um único campo, sem tocar no banco.
 *
 * Diferente de `planCustomValueWrites` (que recebe a ficha
 * inteira), aqui o auto-save é por campo — o agente sai de um input
 * e só aquele valor é gravado. Isso evita que uma edição em
 * andamento num segundo campo seja sobrescrita por um save alheio.
 */
export function planSingleFieldWrite(
  contactId: string,
  fieldId: string,
  value: string,
): LeadValueWritePlan {
  const trimmed = value.trim();
  return trimmed === ""
    ? { upserts: [], clearedFieldIds: [fieldId] }
    : {
        upserts: [{ contact_id: contactId, custom_field_id: fieldId, value: trimmed }],
        clearedFieldIds: [],
      };
}

/**
 * Agrupa os campos em blocos de exibição do painel da Inbox e do
 * diálogo de contato — mesma função nos dois lugares para que a
 * ordem nunca divirja entre telas.
 */
export function buildPanelGroups(
  fields: readonly LeadField[],
  opts?: { includeHidden?: boolean; scope?: LeadFieldScope },
): LeadFieldGroup[] {
  return groupFieldsBySection(selectVisibleFields(fields, opts));
}

// ============================================================
// FORMATAÇÃO PARA EXIBIÇÃO
// ============================================================

/** Valor pronto para leitura (não para edição) — usado no resumo. */
export function formatFieldValueForDisplay(
  field: {
    field_type?: LeadField["field_type"];
    field_options?: LeadField["field_options"];
  },
  raw: string | undefined,
): string {
  if (isEmptyValue(field.field_type, raw)) return "";
  const type = normalizeFieldType(field.field_type);

  if (type === "multiselect") {
    const choices = readChoices({ field_options: field.field_options });
    const labels = new Map(choices.map((c) => [c.value, c.label]));
    return parseMultiValue(raw)
      .map((v) => labels.get(v) ?? v)
      .join(", ");
  }

  if (type === "checkbox") return raw === "true" ? "Sim" : "Não";

  if (type === "select") {
    const choices = readChoices({ field_options: field.field_options });
    return choices.find((c) => c.value === raw)?.label ?? String(raw);
  }

  return String(raw ?? "");
}
