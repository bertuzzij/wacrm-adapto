import {
  AGENDA_EVENT_STATUSES,
  AGENDA_EVENT_TYPES,
  SCHEDULED_ATTACHMENT_KINDS,
  SCHEDULED_MESSAGE_RECURRENCES,
  SCHEDULED_MESSAGE_TYPES,
  type AgendaEventStatus,
  type AgendaEventType,
  type AgendaFeedItem,
  type CreateAgendaEventInput,
  type CreateScheduledMessageInput,
  type ScheduledAttachmentKind,
  type ScheduledMessageAttachment,
  type ScheduledMessageRecurrence,
  type ScheduledMessageStatus,
  type ScheduledMessageType,
} from "./types";

export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
export const MEDIA_CAPTION_MAX = 1024;
export const TEXT_MESSAGE_MAX = 4096;
export const MAX_SCHEDULED_ATTACHMENTS = 5;

export const DEFAULT_WHATSAPP_REMINDER_TEMPLATE =
  'Olá {{nome}}, lembrete do nosso compromisso "{{titulo}}" em {{data}} às {{hora}}.';

export const REMINDER_PRESETS_MINUTES = [0, 15, 30, 60, 120, 1440] as const;

export interface EventTypeMeta {
  key: AgendaEventType;
  label: string;
  color: string;
  badgeClass: string;
  dotClass: string;
}

export const EVENT_TYPE_META: Record<AgendaEventType, EventTypeMeta> = {
  meeting: {
    key: "meeting",
    label: "Reunião",
    color: "#3b82f6",
    badgeClass:
      "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400",
    dotClass: "bg-blue-500",
  },
  call: {
    key: "call",
    label: "Ligação",
    color: "#10b981",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    dotClass: "bg-emerald-500",
  },
  follow_up: {
    key: "follow_up",
    label: "Follow-up",
    color: "#f59e0b",
    badgeClass:
      "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    dotClass: "bg-amber-500",
  },
  visit: {
    key: "visit",
    label: "Visita",
    color: "#8b5cf6",
    badgeClass:
      "border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-400",
    dotClass: "bg-violet-500",
  },
  task: {
    key: "task",
    label: "Tarefa",
    color: "#ec4899",
    badgeClass:
      "border-pink-500/30 bg-pink-500/10 text-pink-600 dark:text-pink-400",
    dotClass: "bg-pink-500",
  },
  other: {
    key: "other",
    label: "Outro",
    color: "#64748b",
    badgeClass:
      "border-slate-500/30 bg-slate-500/10 text-slate-600 dark:text-slate-400",
    dotClass: "bg-slate-500",
  },
};

export function isAgendaEventType(value: unknown): value is AgendaEventType {
  return (
    typeof value === "string" &&
    (AGENDA_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export function isAgendaEventStatus(
  value: unknown,
): value is AgendaEventStatus {
  return (
    typeof value === "string" &&
    (AGENDA_EVENT_STATUSES as readonly string[]).includes(value)
  );
}

export function isScheduledMessageType(
  value: unknown,
): value is ScheduledMessageType {
  return (
    typeof value === "string" &&
    (SCHEDULED_MESSAGE_TYPES as readonly string[]).includes(value)
  );
}

export function isScheduledAttachmentKind(
  value: unknown,
): value is ScheduledAttachmentKind {
  return (
    typeof value === "string" &&
    (SCHEDULED_ATTACHMENT_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Normaliza a lista de anexos de uma mensagem agendada, aceitando o novo
 * formato `attachments[]` ou fazendo fallback automático para as colunas
 * legadas (`message_type` + `media_url`).
 */
export function normalizeScheduledAttachments(input: {
  attachments?: unknown;
  message_type?: string | null;
  media_url?: string | null;
  media_path?: string | null;
  filename?: string | null;
}): ScheduledMessageAttachment[] {
  if (Array.isArray(input.attachments) && input.attachments.length > 0) {
    const clean: ScheduledMessageAttachment[] = [];
    for (const raw of input.attachments) {
      if (!raw || typeof raw !== "object") continue;
      const rec = raw as Record<string, unknown>;
      const kind = rec.kind;
      const url = typeof rec.media_url === "string" ? rec.media_url.trim() : "";
      if (!isScheduledAttachmentKind(kind) || !url) continue;
      clean.push({
        kind,
        media_url: url,
        media_path:
          typeof rec.media_path === "string" && rec.media_path.trim()
            ? rec.media_path.trim()
            : null,
        filename:
          typeof rec.filename === "string" && rec.filename.trim()
            ? rec.filename.trim()
            : null,
      });
    }
    if (clean.length > 0) return clean;
  }

  const legacyUrl = (input.media_url ?? "").trim();
  if (legacyUrl && isScheduledAttachmentKind(input.message_type)) {
    return [
      {
        kind: input.message_type,
        media_url: legacyUrl,
        media_path: input.media_path?.trim() || null,
        filename: input.filename?.trim() || null,
      },
    ];
  }

  return [];
}

export interface PlannedDeliveryStep {
  messageType: ScheduledMessageType;
  contentText?: string;
  mediaUrl?: string;
  filename?: string;
}

/**
 * Converte texto + lista opcional de anexos na sequência exata de mensagens
 * WhatsApp a enviar:
 * - Sem anexos: 1 mensagem de texto.
 * - 1 anexo (imagem/vídeo/documento) + texto até 1024 chars: 1 mensagem de
 *   mídia levando o texto como legenda.
 * - Áudio + texto, texto longo (>1024 chars) + mídia, ou múltiplos anexos:
 *   envia o texto primeiro (se houver) e depois cada anexo em ordem.
 */
export function planScheduledDeliverySteps(
  contentText: string | null | undefined,
  attachments: readonly ScheduledMessageAttachment[],
): PlannedDeliveryStep[] {
  const text = (contentText ?? "").trim();

  if (attachments.length === 0) {
    return text ? [{ messageType: "text", contentText: text }] : [];
  }

  if (attachments.length === 1) {
    const only = attachments[0];
    if (only.kind !== "audio" && text.length <= MEDIA_CAPTION_MAX) {
      return [
        {
          messageType: only.kind,
          contentText: text || undefined,
          mediaUrl: only.media_url,
          filename: only.filename ?? undefined,
        },
      ];
    }
  }

  const steps: PlannedDeliveryStep[] = [];
  if (text) {
    steps.push({ messageType: "text", contentText: text });
  }
  for (const att of attachments) {
    steps.push({
      messageType: att.kind,
      mediaUrl: att.media_url,
      filename: att.filename ?? undefined,
    });
  }
  return steps;
}

export function isScheduledMessageRecurrence(
  value: unknown,
): value is ScheduledMessageRecurrence {
  return (
    typeof value === "string" &&
    (SCHEDULED_MESSAGE_RECURRENCES as readonly string[]).includes(value)
  );
}

export function normalizeTimezone(raw?: string | null): string {
  const candidate = (raw ?? "").trim();
  if (!candidate) return DEFAULT_TIMEZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function parseIsoDate(raw: unknown): Date | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function computeReminderAt(
  startsAtIso: string,
  minutesBefore: number | null | undefined,
): string | null {
  if (minutesBefore === null || minutesBefore === undefined) return null;
  if (!Number.isFinite(minutesBefore) || minutesBefore < 0) return null;
  const start = parseIsoDate(startsAtIso);
  if (!start) return null;
  return new Date(start.getTime() - minutesBefore * 60_000).toISOString();
}

export type ValidationResult = { ok: true } | { ok: false; error: string };

export function validateAgendaEventInput(
  input: CreateAgendaEventInput,
): ValidationResult {
  const title = (input.title ?? "").trim();
  if (!title) {
    return { ok: false, error: "Informe um título para o compromisso." };
  }
  if (title.length > 200) {
    return {
      ok: false,
      error: "O título do compromisso deve ter no máximo 200 caracteres.",
    };
  }

  if (input.event_type !== undefined && !isAgendaEventType(input.event_type)) {
    return { ok: false, error: "Tipo de compromisso inválido." };
  }

  const start = parseIsoDate(input.starts_at);
  if (!start) {
    return { ok: false, error: "Informe uma data e hora de início válidas." };
  }

  if (input.ends_at) {
    const end = parseIsoDate(input.ends_at);
    if (!end) {
      return { ok: false, error: "Data e hora de término inválidas." };
    }
    if (end.getTime() < start.getTime()) {
      return {
        ok: false,
        error: "O término do compromisso não pode ser anterior ao início.",
      };
    }
  }

  if (
    input.reminder_minutes_before !== undefined &&
    input.reminder_minutes_before !== null &&
    (!Number.isInteger(input.reminder_minutes_before) ||
      input.reminder_minutes_before < 0)
  ) {
    return {
      ok: false,
      error: "Antecedência do lembrete interno inválida.",
    };
  }

  if (input.whatsapp_reminder_enabled) {
    if (!input.contact_id && !input.conversation_id) {
      return {
        ok: false,
        error:
          "Selecione um contato para ativar o lembrete automático no WhatsApp.",
      };
    }
    const mins = input.whatsapp_reminder_minutes_before;
    if (
      mins === undefined ||
      mins === null ||
      !Number.isInteger(mins) ||
      mins < 0
    ) {
      return {
        ok: false,
        error: "Informe a antecedência do lembrete no WhatsApp.",
      };
    }
    const msg = (input.whatsapp_reminder_message ?? "").trim();
    if (!msg) {
      return {
        ok: false,
        error: "Informe o texto do lembrete no WhatsApp.",
      };
    }
    if (msg.length > TEXT_MESSAGE_MAX) {
      return {
        ok: false,
        error: `O texto do lembrete excede ${TEXT_MESSAGE_MAX} caracteres.`,
      };
    }
  }

  return { ok: true };
}

export function validateScheduledMessageInput(
  input: CreateScheduledMessageInput,
): ValidationResult {
  if (!input.contact_id && !input.conversation_id) {
    return {
      ok: false,
      error: "Selecione um contato ou conversa para agendar a mensagem.",
    };
  }

  if (input.message_type !== undefined && !isScheduledMessageType(input.message_type)) {
    return { ok: false, error: "Tipo de mensagem agendada inválido." };
  }

  if (input.attachments !== undefined && input.attachments !== null) {
    if (!Array.isArray(input.attachments)) {
      return { ok: false, error: "Lista de anexos inválida." };
    }
    if (input.attachments.length > MAX_SCHEDULED_ATTACHMENTS) {
      return {
        ok: false,
        error: `Você pode adicionar no máximo ${MAX_SCHEDULED_ATTACHMENTS} anexos por agendamento.`,
      };
    }
    for (const item of input.attachments) {
      if (
        !item ||
        !isScheduledAttachmentKind(item.kind) ||
        !(item.media_url ?? "").trim()
      ) {
        return {
          ok: false,
          error: "Um dos anexos informados está incompleto ou inválido.",
        };
      }
    }
  }

  const contentText = (input.content_text ?? "").trim();
  const attachments = normalizeScheduledAttachments(input);

  // Retrocompatibilidade: se o chamador especificou explicitamente um tipo de
  // mídia sem enviar nenhum anexo nem media_url, rejeita.
  if (
    input.message_type &&
    input.message_type !== "text" &&
    attachments.length === 0
  ) {
    return {
      ok: false,
      error: "Anexe um arquivo para agendar uma mensagem de mídia.",
    };
  }

  if (!contentText && attachments.length === 0) {
    return {
      ok: false,
      error: "Digite uma mensagem de texto ou adicione pelo menos um anexo.",
    };
  }

  if (contentText.length > TEXT_MESSAGE_MAX) {
    return {
      ok: false,
      error: `A mensagem excede o limite de ${TEXT_MESSAGE_MAX} caracteres.`,
    };
  }

  const scheduledFor = parseIsoDate(input.scheduled_for);
  if (!scheduledFor) {
    return { ok: false, error: "Informe uma data e hora de envio válidas." };
  }

  const recurrence = input.recurrence ?? "none";
  if (!isScheduledMessageRecurrence(recurrence)) {
    return { ok: false, error: "Tipo de recorrência inválido." };
  }

  const interval = input.recurrence_interval ?? 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 365) {
    return {
      ok: false,
      error: "O intervalo de recorrência deve estar entre 1 e 365.",
    };
  }

  if (input.recurrence_until) {
    const until = parseIsoDate(input.recurrence_until);
    if (!until) {
      return { ok: false, error: "Data limite de recorrência inválida." };
    }
    if (until.getTime() < scheduledFor.getTime()) {
      return {
        ok: false,
        error: "A data limite da recorrência deve ser posterior ao primeiro envio.",
      };
    }
  }

  return { ok: true };
}

export function canEditScheduledMessage(status: ScheduledMessageStatus): boolean {
  return status === "pending" || status === "failed";
}

export function canCancelScheduledMessage(
  status: ScheduledMessageStatus,
): boolean {
  return status === "pending";
}

// ============================================================
// Cálculo de próxima ocorrência preservando relógio local no timezone
// ============================================================

interface ZonedParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number;
  minute: number;
  second: number;
}

function getZonedParts(date: Date, timezone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(date);
  const pick = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour"),
    minute: pick("minute"),
    second: pick("second"),
  };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Converte componentes locais (year, month, day, hour, minute, second) num
 * timezone IANA de volta para um `Date` UTC, preservando exatamente o relógio
 * local mesmo cruzando transições de horário de verão.
 */
function zonedPartsToUtcDate(parts: ZonedParts, timezone: string): Date {
  const utcGuess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  // Duas iterações garantem convergência mesmo em fronteiras de DST.
  let result = utcGuess;
  for (let i = 0; i < 2; i += 1) {
    const rendered = getZonedParts(new Date(result), timezone);
    const renderedAsUtc = Date.UTC(
      rendered.year,
      rendered.month - 1,
      rendered.day,
      rendered.hour,
      rendered.minute,
      rendered.second,
    );
    const diff = utcGuess - renderedAsUtc;
    result += diff;
    if (diff === 0) break;
  }
  return new Date(result);
}

export function computeNextRecurrence(opts: {
  scheduledFor: string;
  recurrence: ScheduledMessageRecurrence;
  interval?: number;
  timezone?: string | null;
  until?: string | null;
}): string | null {
  if (opts.recurrence === "none") return null;
  const base = parseIsoDate(opts.scheduledFor);
  if (!base) return null;

  const tz = normalizeTimezone(opts.timezone);
  const interval = Math.max(1, Math.floor(opts.interval ?? 1));
  const local = getZonedParts(base, tz);

  let nextLocal: ZonedParts;
  if (opts.recurrence === "daily" || opts.recurrence === "weekly") {
    const addDays = opts.recurrence === "weekly" ? interval * 7 : interval;
    const shifted = new Date(
      Date.UTC(local.year, local.month - 1, local.day + addDays),
    );
    nextLocal = {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: local.hour,
      minute: local.minute,
      second: local.second,
    };
  } else {
    // monthly — ajusta dia para caber em meses mais curtos (ex.: 31/jan → 28/fev)
    const totalMonths = local.year * 12 + (local.month - 1) + interval;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = (totalMonths % 12) + 1;
    const maxDay = daysInMonth(targetYear, targetMonth);
    nextLocal = {
      year: targetYear,
      month: targetMonth,
      day: Math.min(local.day, maxDay),
      hour: local.hour,
      minute: local.minute,
      second: local.second,
    };
  }

  const nextUtc = zonedPartsToUtcDate(nextLocal, tz);

  if (opts.until) {
    const untilDate = parseIsoDate(opts.until);
    if (untilDate && nextUtc.getTime() > untilDate.getTime()) {
      return null;
    }
  }

  return nextUtc.toISOString();
}

/**
 * Renderiza placeholders de lembrete WhatsApp para cliente:
 *   {{nome}}, {{titulo}}, {{data}}, {{hora}}
 */
export function renderReminderTemplate(
  template: string | null | undefined,
  vars: {
    contactName?: string | null;
    title: string;
    startsAt: string;
    timezone?: string | null;
  },
): string {
  const source =
    (template ?? "").trim() || DEFAULT_WHATSAPP_REMINDER_TEMPLATE;
  const tz = normalizeTimezone(vars.timezone);
  const date = parseIsoDate(vars.startsAt);

  const formattedDate = date
    ? new Intl.DateTimeFormat("pt-BR", {
        timeZone: tz,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(date)
    : "";

  const formattedTime = date
    ? new Intl.DateTimeFormat("pt-BR", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(date)
    : "";

  const firstName = (vars.contactName ?? "").trim().split(/\s+/)[0] || "cliente";

  return source
    .replace(/\{\{\s*nome\s*\}\}/gi, firstName)
    .replace(/\{\{\s*titulo\s*\}\}/gi, vars.title.trim())
    .replace(/\{\{\s*data\s*\}\}/gi, formattedDate)
    .replace(/\{\{\s*hora\s*\}\}/gi, formattedTime);
}

export interface QuickSchedulePreset {
  id: string;
  label: string;
  date: Date;
}

export function buildQuickSchedulePresets(now = new Date()): QuickSchedulePreset[] {
  const inOneHour = new Date(now.getTime() + 60 * 60_000);
  inOneHour.setSeconds(0, 0);

  const todayEvening = new Date(now);
  todayEvening.setHours(18, 0, 0, 0);

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);

  const nextMonday = new Date(now);
  const dayOfWeek = nextMonday.getDay(); // 0=Dom..6=Sáb
  const daysUntilMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  nextMonday.setDate(nextMonday.getDate() + daysUntilMonday);
  nextMonday.setHours(9, 0, 0, 0);

  const presets: QuickSchedulePreset[] = [
    { id: "in_1h", label: "Em 1 hora", date: inOneHour },
  ];

  if (todayEvening.getTime() > now.getTime() + 15 * 60_000) {
    presets.push({
      id: "today_18",
      label: "Hoje às 18:00",
      date: todayEvening,
    });
  }

  presets.push(
    { id: "tomorrow_9", label: "Amanhã às 09:00", date: tomorrowMorning },
    { id: "next_monday_9", label: "Segunda às 09:00", date: nextMonday },
  );

  return presets;
}

/**
 * Converte um Date para o formato aceito por `<input type="datetime-local">`
 * no fuso local do navegador (`YYYY-MM-DDTHH:mm`).
 */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toDateKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Constrói uma grade fixa de 42 dias (6 semanas, começando no domingo)
 * para a visão mensal do calendário.
 */
export function buildMonthGrid(year: number, monthIndex: number): Date[] {
  const firstOfMonth = new Date(year, monthIndex, 1);
  const startOffset = firstOfMonth.getDay(); // 0=Dom
  const gridStart = new Date(year, monthIndex, 1 - startOffset);
  const days: Date[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    days.push(d);
  }
  return days;
}

/**
 * Retorna os 7 dias da semana (Dom..Sáb) contendo `anchorDate`.
 */
export function buildWeekDays(anchorDate: Date): Date[] {
  const start = new Date(
    anchorDate.getFullYear(),
    anchorDate.getMonth(),
    anchorDate.getDate() - anchorDate.getDay(),
  );
  const days: Date[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    days.push(d);
  }
  return days;
}

export function groupFeedItemsByDay(
  items: AgendaFeedItem[],
): Map<string, AgendaFeedItem[]> {
  const map = new Map<string, AgendaFeedItem[]>();
  const sorted = [...items].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );
  for (const item of sorted) {
    const d = new Date(item.timestamp);
    if (Number.isNaN(d.getTime())) continue;
    const key = toDateKey(d);
    const list = map.get(key);
    if (list) {
      list.push(item);
    } else {
      map.set(key, [item]);
    }
  }
  return map;
}

export function formatReminderOffsetLabel(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "Sem lembrete";
  if (minutes === 0) return "No horário";
  if (minutes < 60) return `${minutes} min antes`;
  if (minutes === 60) return "1 hora antes";
  if (minutes < 1440 && minutes % 60 === 0) return `${minutes / 60} horas antes`;
  if (minutes === 1440) return "1 dia antes";
  if (minutes % 1440 === 0) return `${minutes / 1440} dias antes`;
  return `${minutes} min antes`;
}

export function formatRecurrenceLabel(
  recurrence: ScheduledMessageRecurrence,
  interval = 1,
): string {
  if (recurrence === "none") return "Não repetir";
  if (recurrence === "daily") {
    return interval === 1 ? "Diariamente" : `A cada ${interval} dias`;
  }
  if (recurrence === "weekly") {
    return interval === 1 ? "Semanalmente" : `A cada ${interval} semanas`;
  }
  return interval === 1 ? "Mensalmente" : `A cada ${interval} meses`;
}
