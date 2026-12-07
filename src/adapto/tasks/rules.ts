import {
  computeReminderAt,
  parseIsoDate,
  type ValidationResult,
} from "@/adapto/agenda/rules";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  type CreateTaskInput,
  type Task,
  type TaskBucket,
  type TaskCategoryCardId,
  type TaskChecklistItem,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
  type UpdateTaskInput,
} from "./types";

export const TASK_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 4000;
export const TASK_PREVIEW_MAX = 280;
export const TASK_CHECKLIST_MAX_ITEMS = 30;
export const TASK_CHECKLIST_ITEM_MAX_LEN = 240;

export interface TaskTypeMeta {
  key: TaskType;
  label: string;
  shortDescription: string;
  badgeClass: string;
  dotClass: string;
}

export const TASK_TYPE_META: Record<TaskType, TaskTypeMeta> = {
  reminder: {
    key: "reminder",
    label: "Lembrete",
    shortDescription: "Avisos, retornos e pendências gerais",
    badgeClass:
      "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400",
    dotClass: "bg-blue-500",
  },
  forward: {
    key: "forward",
    label: "Encaminhamento",
    shortDescription: "Itens ou mensagens para encaminhar a outro lead",
    badgeClass:
      "border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-400",
    dotClass: "bg-violet-500",
  },
  follow_up: {
    key: "follow_up",
    label: "Follow-up",
    shortDescription: "Retornos de conversas e propostas sem resposta",
    badgeClass:
      "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    dotClass: "bg-amber-500",
  },
  appointment: {
    key: "appointment",
    label: "Compromisso",
    shortDescription: "Reuniões, ligações ou visitas para preparar",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    dotClass: "bg-emerald-500",
  },
  scheduled_action: {
    key: "scheduled_action",
    label: "Envio agendado",
    shortDescription: "Tarefas vinculadas a mensagens agendadas",
    badgeClass:
      "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
    dotClass: "bg-indigo-500",
  },
  other: {
    key: "other",
    label: "Outro",
    shortDescription: "Outras tarefas internas da equipe",
    badgeClass:
      "border-slate-500/30 bg-slate-500/10 text-slate-600 dark:text-slate-400",
    dotClass: "bg-slate-500",
  },
};

export interface TaskPriorityMeta {
  key: TaskPriority;
  label: string;
  weight: number;
  badgeClass: string;
  dotClass: string;
}

export const TASK_PRIORITY_META: Record<TaskPriority, TaskPriorityMeta> = {
  urgent: {
    key: "urgent",
    label: "Urgente",
    weight: 4,
    badgeClass:
      "border-destructive/40 bg-destructive/10 text-destructive",
    dotClass: "bg-destructive",
  },
  high: {
    key: "high",
    label: "Alta",
    weight: 3,
    badgeClass:
      "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    dotClass: "bg-amber-500",
  },
  medium: {
    key: "medium",
    label: "Média",
    weight: 2,
    badgeClass:
      "border-primary/30 bg-primary/10 text-primary",
    dotClass: "bg-primary",
  },
  low: {
    key: "low",
    label: "Baixa",
    weight: 1,
    badgeClass:
      "border-border bg-muted text-muted-foreground",
    dotClass: "bg-muted-foreground",
  },
};

export interface TaskStatusMeta {
  key: TaskStatus;
  label: string;
  badgeClass: string;
}

export const TASK_STATUS_META: Record<TaskStatus, TaskStatusMeta> = {
  pending: {
    key: "pending",
    label: "A fazer",
    badgeClass: "border-primary/30 bg-primary/10 text-primary",
  },
  in_progress: {
    key: "in_progress",
    label: "Em andamento",
    badgeClass:
      "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  completed: {
    key: "completed",
    label: "Concluída",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  cancelled: {
    key: "cancelled",
    label: "Cancelada",
    badgeClass: "border-border bg-muted text-muted-foreground",
  },
};

export function isTaskType(value: unknown): value is TaskType {
  return (
    typeof value === "string" && (TASK_TYPES as readonly string[]).includes(value)
  );
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    typeof value === "string" &&
    (TASK_STATUSES as readonly string[]).includes(value)
  );
}

export function isTaskPriority(value: unknown): value is TaskPriority {
  return (
    typeof value === "string" &&
    (TASK_PRIORITIES as readonly string[]).includes(value)
  );
}

export function isTaskOpenStatus(status: TaskStatus): boolean {
  return status === "pending" || status === "in_progress";
}

/**
 * Normaliza e higieniza o array de subtarefas (`checklist`) vindo de API/DB.
 */
export function sanitizeChecklist(raw: unknown): TaskChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  const items: TaskChecklistItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < raw.length && items.length < TASK_CHECKLIST_MAX_ITEMS; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const text =
      typeof rec.text === "string"
        ? rec.text.trim().slice(0, TASK_CHECKLIST_ITEM_MAX_LEN)
        : "";
    if (!text) continue;
    let id =
      typeof rec.id === "string" && rec.id.trim()
        ? rec.id.trim().slice(0, 64)
        : `item-${i + 1}`;
    while (seen.has(id)) {
      id = `${id}-${items.length + 1}`;
    }
    seen.add(id);
    items.push({
      id,
      text,
      done: Boolean(rec.done),
    });
  }
  return items;
}

export function computeTaskReminderAt(
  dueAtIso: string | null | undefined,
  minutesBefore: number | null | undefined,
): string | null {
  if (!dueAtIso) return null;
  return computeReminderAt(dueAtIso, minutesBefore);
}

export function validateCreateTaskInput(input: CreateTaskInput): ValidationResult {
  const title = (input.title ?? "").trim();
  if (!title) {
    return { ok: false, error: "Informe um título para a tarefa." };
  }
  if (title.length > TASK_TITLE_MAX) {
    return {
      ok: false,
      error: `O título da tarefa deve ter no máximo ${TASK_TITLE_MAX} caracteres.`,
    };
  }

  if (
    input.description !== undefined &&
    input.description !== null &&
    input.description.trim().length > TASK_DESCRIPTION_MAX
  ) {
    return {
      ok: false,
      error: `A descrição deve ter no máximo ${TASK_DESCRIPTION_MAX} caracteres.`,
    };
  }

  if (input.task_type !== undefined && !isTaskType(input.task_type)) {
    return { ok: false, error: "Tipo de tarefa inválido." };
  }

  if (input.status !== undefined && !isTaskStatus(input.status)) {
    return { ok: false, error: "Status de tarefa inválido." };
  }

  if (input.priority !== undefined && !isTaskPriority(input.priority)) {
    return { ok: false, error: "Prioridade de tarefa inválida." };
  }

  if (input.due_at !== undefined && input.due_at !== null && input.due_at !== "") {
    const due = parseIsoDate(input.due_at);
    if (!due) {
      return { ok: false, error: "Informe uma data e hora de prazo válidas." };
    }
  }

  if (
    input.reminder_minutes_before !== undefined &&
    input.reminder_minutes_before !== null
  ) {
    if (
      !Number.isInteger(input.reminder_minutes_before) ||
      input.reminder_minutes_before < 0
    ) {
      return { ok: false, error: "Antecedência do lembrete inválida." };
    }
    if (!input.due_at) {
      return {
        ok: false,
        error: "Defina um prazo para ativar o lembrete automático da tarefa.",
      };
    }
  }

  if (input.checklist !== undefined && input.checklist !== null) {
    if (!Array.isArray(input.checklist)) {
      return { ok: false, error: "Checklist inválido." };
    }
    if (input.checklist.length > TASK_CHECKLIST_MAX_ITEMS) {
      return {
        ok: false,
        error: `O checklist suporta no máximo ${TASK_CHECKLIST_MAX_ITEMS} itens.`,
      };
    }
  }

  return { ok: true };
}

export function validateUpdateTaskInput(input: UpdateTaskInput): ValidationResult {
  if (input.title !== undefined) {
    const title = (input.title ?? "").trim();
    if (!title) {
      return { ok: false, error: "O título da tarefa não pode ficar vazio." };
    }
    if (title.length > TASK_TITLE_MAX) {
      return {
        ok: false,
        error: `O título da tarefa deve ter no máximo ${TASK_TITLE_MAX} caracteres.`,
      };
    }
  }

  if (
    input.description !== undefined &&
    input.description !== null &&
    input.description.trim().length > TASK_DESCRIPTION_MAX
  ) {
    return {
      ok: false,
      error: `A descrição deve ter no máximo ${TASK_DESCRIPTION_MAX} caracteres.`,
    };
  }

  if (input.task_type !== undefined && !isTaskType(input.task_type)) {
    return { ok: false, error: "Tipo de tarefa inválido." };
  }

  if (input.status !== undefined && !isTaskStatus(input.status)) {
    return { ok: false, error: "Status de tarefa inválido." };
  }

  if (input.priority !== undefined && !isTaskPriority(input.priority)) {
    return { ok: false, error: "Prioridade de tarefa inválida." };
  }

  if (input.due_at !== undefined && input.due_at !== null && input.due_at !== "") {
    if (!parseIsoDate(input.due_at)) {
      return { ok: false, error: "Informe uma data e hora de prazo válidas." };
    }
  }

  if (
    input.reminder_minutes_before !== undefined &&
    input.reminder_minutes_before !== null &&
    (!Number.isInteger(input.reminder_minutes_before) ||
      input.reminder_minutes_before < 0)
  ) {
    return { ok: false, error: "Antecedência do lembrete inválida." };
  }

  if (input.checklist !== undefined && input.checklist !== null) {
    if (!Array.isArray(input.checklist)) {
      return { ok: false, error: "Checklist inválido." };
    }
    if (input.checklist.length > TASK_CHECKLIST_MAX_ITEMS) {
      return {
        ok: false,
        error: `O checklist suporta no máximo ${TASK_CHECKLIST_MAX_ITEMS} itens.`,
      };
    }
  }

  return { ok: true };
}

function endOfLocalDay(date: Date): Date {
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return end;
}

function startOfLocalDay(date: Date): Date {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

export function isTaskOverdue(
  task: Pick<Task, "status" | "due_at">,
  now = new Date(),
): boolean {
  if (!isTaskOpenStatus(task.status) || !task.due_at) return false;
  const due = parseIsoDate(task.due_at);
  if (!due) return false;
  return due.getTime() < now.getTime();
}

/**
 * Classifica uma tarefa na aba correta da tela `/tasks`:
 *  - `today`: abertas atrasadas ou vencendo até o final do dia atual
 *  - `scheduled`: abertas com prazo após hoje
 *  - `no_date`: abertas sem prazo definido
 *  - `completed`: concluídas ou canceladas
 */
export function classifyTaskBucket(
  task: Pick<Task, "status" | "due_at">,
  now = new Date(),
): TaskBucket {
  if (!isTaskOpenStatus(task.status)) return "completed";
  if (!task.due_at) return "no_date";
  const due = parseIsoDate(task.due_at);
  if (!due) return "no_date";
  return due.getTime() <= endOfLocalDay(now).getTime() ? "today" : "scheduled";
}

/**
 * Ordenação "Em ordem de prioridade":
 *   1. Atrasadas primeiro (mais antiga no topo);
 *   2. Peso da prioridade (Urgente > Alta > Média > Baixa);
 *   3. Prazo mais próximo primeiro (tarefas sem prazo vão depois das datadas);
 *   4. Mais antiga por `created_at`.
 */
export function compareTasksByUrgency(
  a: Pick<Task, "status" | "priority" | "due_at" | "created_at">,
  b: Pick<Task, "status" | "priority" | "due_at" | "created_at">,
  now = new Date(),
): number {
  const aOverdue = isTaskOverdue(a, now);
  const bOverdue = isTaskOverdue(b, now);
  if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;

  if (aOverdue && bOverdue) {
    const aDue = new Date(a.due_at!).getTime();
    const bDue = new Date(b.due_at!).getTime();
    if (aDue !== bDue) return aDue - bDue;
  }

  const aWeight = TASK_PRIORITY_META[a.priority]?.weight ?? 0;
  const bWeight = TASK_PRIORITY_META[b.priority]?.weight ?? 0;
  if (aWeight !== bWeight) return bWeight - aWeight;

  const aHasDue = Boolean(a.due_at);
  const bHasDue = Boolean(b.due_at);
  if (aHasDue !== bHasDue) return aHasDue ? -1 : 1;

  if (a.due_at && b.due_at) {
    const diff = new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
    if (diff !== 0) return diff;
  }

  return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
}

export interface TaskDueBadgeInfo {
  label: string;
  tone: "overdue" | "today" | "upcoming" | "none" | "done";
}

export function formatTaskDueBadge(
  dueAt: string | null,
  status: TaskStatus,
  now = new Date(),
): TaskDueBadgeInfo {
  if (status === "completed") {
    return { label: "Concluída", tone: "done" };
  }
  if (status === "cancelled") {
    return { label: "Cancelada", tone: "none" };
  }
  if (!dueAt) {
    return { label: "Sem prazo", tone: "none" };
  }
  const due = parseIsoDate(dueAt);
  if (!due) {
    return { label: "Sem prazo", tone: "none" };
  }

  const diffMs = due.getTime() - now.getTime();
  const hh = String(due.getHours()).padStart(2, "0");
  const mm = String(due.getMinutes()).padStart(2, "0");

  if (diffMs < 0) {
    const overdueMs = -diffMs;
    const overdueMinutes = Math.max(1, Math.floor(overdueMs / 60_000));
    const overdueHours = Math.floor(overdueMs / 3_600_000);
    const dayDiff = Math.floor(
      (startOfLocalDay(now).getTime() - startOfLocalDay(due).getTime()) /
        86_400_000,
    );

    if (dayDiff >= 1) {
      return {
        label:
          dayDiff === 1 ? "Atrasado há 1 dia" : `Atrasado há ${dayDiff} dias`,
        tone: "overdue",
      };
    }
    if (overdueHours >= 1) {
      return {
        label: `Atrasado há ${overdueHours}h`,
        tone: "overdue",
      };
    }
    return {
      label: `Atrasado há ${overdueMinutes} min`,
      tone: "overdue",
    };
  }

  const todayEnd = endOfLocalDay(now);
  if (due.getTime() <= todayEnd.getTime()) {
    return { label: `Hoje às ${hh}:${mm}`, tone: "today" };
  }

  const dayDiff = Math.round(
    (startOfLocalDay(due).getTime() - startOfLocalDay(now).getTime()) /
      86_400_000,
  );
  if (dayDiff === 1) {
    return { label: `Amanhã às ${hh}:${mm}`, tone: "upcoming" };
  }
  if (dayDiff <= 7) {
    return { label: `Em ${dayDiff} dias`, tone: "upcoming" };
  }

  const dd = String(due.getDate()).padStart(2, "0");
  const mo = String(due.getMonth() + 1).padStart(2, "0");
  return { label: `${dd}/${mo} às ${hh}:${mm}`, tone: "upcoming" };
}

export function getChecklistProgress(
  checklist: readonly TaskChecklistItem[] | null | undefined,
): { done: number; total: number } {
  if (!checklist || checklist.length === 0) return { done: 0, total: 0 };
  let done = 0;
  for (const item of checklist) {
    if (item.done) done += 1;
  }
  return { done, total: checklist.length };
}

/**
 * Conta quantas tarefas abertas pertencem ao card de categoria informado.
 * Observação: o card `scheduled_action` contabiliza tanto tarefas com
 * `task_type === 'scheduled_action'` quanto qualquer tarefa aberta que tenha
 * uma `scheduled_message_id` vinculada.
 */
export function matchesTaskCategoryCard(
  task: Pick<Task, "task_type" | "scheduled_message_id">,
  cardId: TaskCategoryCardId,
): boolean {
  if (cardId === "scheduled_action") {
    return (
      task.task_type === "scheduled_action" ||
      Boolean(task.scheduled_message_id)
    );
  }
  if (cardId === "reminder") {
    return (
      task.task_type === "reminder" ||
      task.task_type === "appointment" ||
      task.task_type === "other"
    );
  }
  return task.task_type === cardId;
}

/**
 * Quantidade exibida no badge da sidebar ("Tarefas"):
 * tarefas abertas atrasadas ou vencendo hoje (bucket `today`).
 */
export function computeActionableTaskCount(
  tasks: ReadonlyArray<Pick<Task, "status" | "due_at">>,
  now = new Date(),
): number {
  let count = 0;
  for (const task of tasks) {
    if (classifyTaskBucket(task, now) === "today") {
      count += 1;
    }
  }
  return count;
}

export function buildSourceMessagePreview(input: {
  content_type?: string | null;
  content_text?: string | null;
}): string {
  const text = (input.content_text ?? "").trim();
  if (text) {
    return text.length > TASK_PREVIEW_MAX
      ? `${text.slice(0, TASK_PREVIEW_MAX - 1)}…`
      : text;
  }
  const kind = input.content_type ?? "mensagem";
  const labels: Record<string, string> = {
    image: "[Imagem]",
    video: "[Vídeo]",
    audio: "[Áudio]",
    document: "[Documento]",
    sticker: "[Figurinha]",
    location: "[Localização]",
    contacts: "[Contato]",
  };
  return labels[kind] ?? `[${kind}]`;
}
