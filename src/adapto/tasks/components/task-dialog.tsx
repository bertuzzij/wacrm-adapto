"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  ArrowRightLeft,
  Bell,
  CalendarClock,
  CheckSquare,
  ListChecks,
  Loader2,
  MessageSquareQuote,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useEntitlements } from "@/adapto/entitlements/context";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  buildQuickSchedulePresets,
  formatReminderOffsetLabel,
  REMINDER_PRESETS_MINUTES,
  toDateTimeLocalValue,
} from "@/adapto/agenda/rules";
import type {
  AgendaContactSummary,
  AgendaDealSummary,
  AgendaEvent,
  AgendaMemberSummary,
  ScheduledMessage,
} from "@/adapto/agenda/types";
import { ContactPicker } from "@/adapto/agenda/components/contact-picker";
import { ScheduleMessageDialog } from "@/adapto/agenda/components/schedule-message-dialog";
import {
  TASK_CHECKLIST_MAX_ITEMS,
  TASK_PRIORITY_META,
  TASK_STATUS_META,
  TASK_TYPE_META,
  validateCreateTaskInput,
} from "../rules";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
  type Task,
  type TaskChecklistItem,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from "../types";

export interface TaskDialogInitialContext {
  title?: string;
  description?: string;
  taskType?: TaskType;
  priority?: TaskPriority;
  dueDate?: Date | null;
  contact?: AgendaContactSummary | null;
  conversationId?: string | null;
  sourceMessageId?: string | null;
  sourceMessagePreview?: string | null;
  targetContact?: AgendaContactSummary | null;
  scheduledMessageId?: string | null;
  agendaEventId?: string | null;
  dealId?: string | null;
}

interface TaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingTask?: Task | null;
  /** Travar o contato/conversa quando aberto direto da Inbox. */
  lockedContact?: AgendaContactSummary | null;
  lockedConversationId?: string | null;
  initialContext?: TaskDialogInitialContext | null;
  members?: AgendaMemberSummary[];
  onSaved?: (task: Task) => void;
}

export function TaskDialog({
  open,
  onOpenChange,
  editingTask,
  lockedContact,
  lockedConversationId,
  initialContext,
  members: providedMembers,
  onSaved,
}: TaskDialogProps) {
  const { accountId, user } = useAuth();
  const { hasModule } = useEntitlements();
  const pipelinesEnabled = hasModule("pipelines");

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [taskType, setTaskType] = useState<TaskType>("reminder");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [status, setStatus] = useState<TaskStatus>("pending");
  const [dueAtLocal, setDueAtLocal] = useState("");
  const [reminderMinutes, setReminderMinutes] = useState<string>("15");
  const [assignedTo, setAssignedTo] = useState<string>("");

  const [contact, setContact] = useState<AgendaContactSummary | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [sourceMessageId, setSourceMessageId] = useState<string | null>(null);
  const [sourceMessagePreview, setSourceMessagePreview] = useState<string | null>(
    null,
  );
  const [targetContact, setTargetContact] =
    useState<AgendaContactSummary | null>(null);

  const [scheduledMessageId, setScheduledMessageId] = useState<string>("");
  const [agendaEventId, setAgendaEventId] = useState<string>("");
  const [dealId, setDealId] = useState<string>("");

  const [checklist, setChecklist] = useState<TaskChecklistItem[]>([]);
  const [newChecklistText, setNewChecklistText] = useState("");

  const [members, setMembers] = useState<AgendaMemberSummary[]>(
    providedMembers ?? [],
  );
  const [scheduledMessages, setScheduledMessages] = useState<ScheduledMessage[]>(
    [],
  );
  const [agendaEvents, setAgendaEvents] = useState<AgendaEvent[]>([]);
  const [contactDeals, setContactDeals] = useState<AgendaDealSummary[]>([]);

  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const presets = useMemo(() => buildQuickSchedulePresets(), [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Carrega membros da conta se não fornecidos
  useEffect(() => {
    if (providedMembers && providedMembers.length > 0) {
      setMembers(providedMembers);
      return;
    }
    if (!open || !accountId) return;
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("user_id, full_name, email, avatar_url")
      .eq("account_id", accountId)
      .then(({ data }) => {
        if (!cancelled && data) setMembers(data as AgendaMemberSummary[]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, accountId, providedMembers]);

  // Carrega mensagens agendadas pendentes e compromissos agendados para vínculo
  const loadLinkables = useCallback(async () => {
    if (!open || !accountId) return;
    try {
      const msgQs = new URLSearchParams({ status: "pending", limit: "40" });
      const evQs = new URLSearchParams({ status: "scheduled", limit: "40" });
      if (contact?.id) {
        msgQs.set("contact_id", contact.id);
        evQs.set("contact_id", contact.id);
      }

      const [msgRes, evRes] = await Promise.all([
        fetch(`/api/adapto/agenda/messages?${msgQs.toString()}`),
        fetch(`/api/adapto/agenda/events?${evQs.toString()}`),
      ]);
      if (msgRes.ok) {
        const json = await msgRes.json().catch(() => ({}));
        setScheduledMessages((json.messages ?? []) as ScheduledMessage[]);
      }
      if (evRes.ok) {
        const json = await evRes.json().catch(() => ({}));
        setAgendaEvents((json.events ?? []) as AgendaEvent[]);
      }
    } catch {
      // Listas opcionais
    }
  }, [open, accountId, contact?.id]);

  useEffect(() => {
    void loadLinkables();
  }, [loadLinkables]);

  // Carrega negócios do contato quando pipelines estiver habilitado
  useEffect(() => {
    if (!open || !accountId || !pipelinesEnabled || !contact?.id) {
      setContactDeals([]);
      return;
    }
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("deals")
      .select("id, title, value, status")
      .eq("account_id", accountId)
      .eq("contact_id", contact.id)
      .order("updated_at", { ascending: false })
      .limit(20)
      .then(({ data }) => {
        if (!cancelled) setContactDeals((data ?? []) as AgendaDealSummary[]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, accountId, pipelinesEnabled, contact?.id]);

  // Inicializa o formulário ao abrir
  useEffect(() => {
    if (!open) return;

    if (editingTask) {
      setTitle(editingTask.title);
      setDescription(editingTask.description ?? "");
      setTaskType(editingTask.task_type);
      setPriority(editingTask.priority);
      setStatus(editingTask.status);
      setDueAtLocal(
        editingTask.due_at
          ? toDateTimeLocalValue(new Date(editingTask.due_at))
          : "",
      );
      setReminderMinutes(
        editingTask.reminder_minutes_before === null
          ? "off"
          : String(editingTask.reminder_minutes_before),
      );
      setAssignedTo(editingTask.assigned_to ?? "");
      setContact(editingTask.contact ?? lockedContact ?? null);
      setConversationId(
        editingTask.conversation_id ?? lockedConversationId ?? null,
      );
      setSourceMessageId(editingTask.source_message_id ?? null);
      setSourceMessagePreview(editingTask.source_message_preview ?? null);
      setTargetContact(editingTask.target_contact ?? null);
      setScheduledMessageId(editingTask.scheduled_message_id ?? "");
      setAgendaEventId(editingTask.agenda_event_id ?? "");
      setDealId(editingTask.deal_id ?? "");
      setChecklist(editingTask.checklist ?? []);
      setNewChecklistText("");
      return;
    }

    setTitle(initialContext?.title ?? "");
    setDescription(initialContext?.description ?? "");
    setTaskType(initialContext?.taskType ?? "reminder");
    setPriority(initialContext?.priority ?? "medium");
    setStatus("pending");
    setDueAtLocal(
      initialContext?.dueDate
        ? toDateTimeLocalValue(initialContext.dueDate)
        : "",
    );
    setReminderMinutes("15");
    setAssignedTo(user?.id ?? "");
    setContact(lockedContact ?? initialContext?.contact ?? null);
    setConversationId(
      lockedConversationId ?? initialContext?.conversationId ?? null,
    );
    setSourceMessageId(initialContext?.sourceMessageId ?? null);
    setSourceMessagePreview(initialContext?.sourceMessagePreview ?? null);
    setTargetContact(initialContext?.targetContact ?? null);
    setScheduledMessageId(initialContext?.scheduledMessageId ?? "");
    setAgendaEventId(initialContext?.agendaEventId ?? "");
    setDealId(initialContext?.dealId ?? "");
    setChecklist([]);
    setNewChecklistText("");
  }, [
    open,
    editingTask,
    lockedContact,
    lockedConversationId,
    initialContext,
    user?.id,
  ]);

  const handleAddChecklistItem = () => {
    const text = newChecklistText.trim();
    if (!text) return;
    if (checklist.length >= TASK_CHECKLIST_MAX_ITEMS) {
      toast.error(`Limite de ${TASK_CHECKLIST_MAX_ITEMS} itens atingido.`);
      return;
    }
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `chk-${Date.now()}-${checklist.length}`;
    setChecklist((prev) => [...prev, { id, text, done: false }]);
    setNewChecklistText("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    let dueAtIso: string | null = null;
    if (dueAtLocal.trim()) {
      const parsed = new Date(dueAtLocal);
      if (Number.isNaN(parsed.getTime())) {
        toast.error("Informe uma data e hora de prazo válidas.");
        return;
      }
      dueAtIso = parsed.toISOString();
    }

    const effectiveReminder =
      dueAtIso && reminderMinutes !== "off" ? Number(reminderMinutes) : null;

    const payload = {
      title: title.trim(),
      description: description.trim() || null,
      task_type: taskType,
      priority,
      status,
      due_at: dueAtIso,
      reminder_minutes_before: effectiveReminder,
      assigned_to: assignedTo || null,
      contact_id: contact?.id ?? null,
      conversation_id: contact?.id ? conversationId : null,
      source_message_id: sourceMessageId,
      source_message_preview: sourceMessagePreview,
      target_contact_id: targetContact?.id ?? null,
      scheduled_message_id: scheduledMessageId || null,
      agenda_event_id: agendaEventId || null,
      deal_id: dealId || null,
      checklist,
    };

    const validation = validateCreateTaskInput(payload);
    if (!validation.ok) {
      toast.error(validation.error);
      return;
    }

    setSaving(true);
    try {
      const url = editingTask
        ? `/api/adapto/tasks/${editingTask.id}`
        : "/api/adapto/tasks";
      const method = editingTask ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível salvar a tarefa.");
        return;
      }

      toast.success(
        editingTask ? "Tarefa atualizada!" : "Tarefa criada com sucesso!",
      );
      onSaved?.(json.task as Task);
      onOpenChange(false);
    } catch {
      toast.error("Erro de rede ao salvar tarefa.");
    } finally {
      setSaving(false);
    }
  };

  const showForwardSection =
    taskType === "forward" || Boolean(targetContact) || Boolean(sourceMessageId);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-2xl flex-col overflow-x-hidden overflow-y-auto sm:max-w-2xl">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="flex items-center gap-2">
              <ListChecks className="h-5 w-5 shrink-0 text-primary" />
              <span className="truncate">
                {editingTask ? "Editar tarefa" : "Nova tarefa"}
              </span>
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="min-w-0 w-full space-y-4">
            {/* Título */}
            <div className="space-y-1.5">
              <Label htmlFor="adapto-task-title">Título</Label>
              <Input
                id="adapto-task-title"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Encaminhar orçamento para o lead, Retornar cliente sobre contrato..."
                required
              />
            </div>

            {/* Tipo */}
            <div className="space-y-1.5">
              <Label>Tipo da tarefa</Label>
              <div className="flex flex-wrap gap-1.5">
                {TASK_TYPES.map((typeKey) => {
                  const meta = TASK_TYPE_META[typeKey];
                  const active = taskType === typeKey;
                  return (
                    <button
                      key={typeKey}
                      type="button"
                      onClick={() => setTaskType(typeKey)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? meta.badgeClass
                          : "border-border bg-card text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Prioridade + Status + Responsável */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="adapto-task-priority">Prioridade</Label>
                <select
                  id="adapto-task-priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as TaskPriority)}
                  className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
                >
                  {TASK_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {TASK_PRIORITY_META[p].label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="adapto-task-status">Status</Label>
                <select
                  id="adapto-task-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TaskStatus)}
                  className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
                >
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {TASK_STATUS_META[s].label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="adapto-task-assignee">Responsável</Label>
                <select
                  id="adapto-task-assignee"
                  value={assignedTo}
                  onChange={(e) => setAssignedTo(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
                >
                  <option value="">Toda a equipe</option>
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.full_name || m.email || m.user_id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Prazo opcional + presets + lembrete */}
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="adapto-task-due" className="text-xs font-medium">
                  Prazo (opcional)
                </Label>
                <div className="flex flex-wrap gap-1">
                  {presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        setDueAtLocal(toDateTimeLocalValue(preset.date))
                      }
                      className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                    >
                      {preset.label}
                    </button>
                  ))}
                  {dueAtLocal ? (
                    <button
                      type="button"
                      onClick={() => setDueAtLocal("")}
                      className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground hover:text-destructive"
                    >
                      Sem prazo
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  id="adapto-task-due"
                  type="datetime-local"
                  value={dueAtLocal}
                  onChange={(e) => setDueAtLocal(e.target.value)}
                />
                <div className="flex items-center gap-2">
                  <Bell className="h-4 w-4 shrink-0 text-primary" />
                  <select
                    aria-label="Lembrete interno"
                    value={dueAtLocal ? reminderMinutes : "off"}
                    disabled={!dueAtLocal}
                    onChange={(e) => setReminderMinutes(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary disabled:opacity-50"
                  >
                    <option value="off">
                      {dueAtLocal
                        ? "Sem lembrete automático"
                        : "Defina um prazo para lembrete"}
                    </option>
                    {REMINDER_PRESETS_MINUTES.map((mins) => (
                      <option key={mins} value={String(mins)}>
                        Lembrete: {formatReminderOffsetLabel(mins)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Prévia da mensagem de origem (quando criada direto de uma bolha) */}
            {sourceMessagePreview ? (
              <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 p-2.5 text-xs">
                <MessageSquareQuote className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-foreground">
                    Mensagem vinculada da conversa
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-muted-foreground">
                    {sourceMessagePreview}
                  </p>
                </div>
              </div>
            ) : null}

            {/* Vínculos: Contato/Chat + Lead de destino (Encaminhamento) */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>
                  {showForwardSection
                    ? "Chat / Contato de origem (opcional)"
                    : "Chat / Contato vinculado (opcional)"}
                </Label>
                <ContactPicker
                  value={contact}
                  onChange={(c) => {
                    setContact(c);
                    setConversationId(null);
                    setDealId("");
                  }}
                  disabled={Boolean(lockedContact)}
                  placeholder="Buscar contato ou telefone..."
                />
              </div>

              {showForwardSection ? (
                <div className="space-y-1.5">
                  <Label className="flex items-center gap-1.5">
                    <ArrowRightLeft className="h-3.5 w-3.5 text-violet-500" />
                    Lead / Contato de destino
                  </Label>
                  <ContactPicker
                    value={targetContact}
                    onChange={setTargetContact}
                    placeholder="Para qual lead encaminhar..."
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label className="flex items-center gap-1.5">
                    <ArrowRightLeft className="h-3.5 w-3.5 text-muted-foreground" />
                    Encaminhar para outro lead (opcional)
                  </Label>
                  <ContactPicker
                    value={targetContact}
                    onChange={setTargetContact}
                    placeholder="Selecionar lead de destino..."
                  />
                </div>
              )}
            </div>

            {/* Vínculo com Mensagem Agendada */}
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <CalendarClock className="h-4 w-4 text-indigo-500" />
                  Mensagem agendada vinculada (opcional)
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => setScheduleDialogOpen(true)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Agendar nova mensagem
                </Button>
              </div>
              <select
                value={scheduledMessageId}
                onChange={(e) => setScheduledMessageId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
              >
                <option value="">Nenhuma mensagem agendada vinculada</option>
                {editingTask?.scheduled_message &&
                !scheduledMessages.some(
                  (m) => m.id === editingTask.scheduled_message_id,
                ) ? (
                  <option value={editingTask.scheduled_message.id}>
                    {format(
                      new Date(editingTask.scheduled_message.scheduled_for),
                      "dd/MM HH:mm",
                      { locale: ptBR },
                    )}{" "}
                    ·{" "}
                    {(
                      editingTask.scheduled_message.content_text ||
                      editingTask.scheduled_message.filename ||
                      `[${editingTask.scheduled_message.message_type}]`
                    ).slice(0, 60)}{" "}
                    ({editingTask.scheduled_message.status})
                  </option>
                ) : null}
                {scheduledMessages.map((msg) => {
                  const who = msg.contact?.name || msg.contact?.phone || "Contato";
                  const when = format(
                    new Date(msg.scheduled_for),
                    "dd/MM HH:mm",
                    { locale: ptBR },
                  );
                  const preview = (
                    msg.content_text ||
                    msg.filename ||
                    `[${msg.message_type}]`
                  ).slice(0, 50);
                  return (
                    <option key={msg.id} value={msg.id}>
                      {when} · {who} — {preview}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Vínculos opcionais: Compromisso da Agenda + Negócio do Pipeline */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="adapto-task-agenda">
                  Compromisso da Agenda (opcional)
                </Label>
                <select
                  id="adapto-task-agenda"
                  value={agendaEventId}
                  onChange={(e) => setAgendaEventId(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
                >
                  <option value="">Nenhum compromisso</option>
                  {editingTask?.agenda_event &&
                  !agendaEvents.some(
                    (e) => e.id === editingTask.agenda_event_id,
                  ) ? (
                    <option value={editingTask.agenda_event.id}>
                      {format(
                        new Date(editingTask.agenda_event.starts_at),
                        "dd/MM HH:mm",
                        { locale: ptBR },
                      )}{" "}
                      · {editingTask.agenda_event.title}
                    </option>
                  ) : null}
                  {agendaEvents.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {format(new Date(ev.starts_at), "dd/MM HH:mm", {
                        locale: ptBR,
                      })}{" "}
                      · {ev.title}
                    </option>
                  ))}
                </select>
              </div>

              {pipelinesEnabled ? (
                <div className="space-y-1.5">
                  <Label htmlFor="adapto-task-deal">
                    Negócio vinculado (opcional)
                  </Label>
                  <select
                    id="adapto-task-deal"
                    value={dealId}
                    disabled={!contact || contactDeals.length === 0}
                    onChange={(e) => setDealId(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary disabled:opacity-50"
                  >
                    <option value="">
                      {!contact
                        ? "Selecione um contato primeiro"
                        : contactDeals.length === 0
                          ? "Nenhum negócio deste contato"
                          : "Nenhum negócio"}
                    </option>
                    {contactDeals.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>

            {/* Subtarefas / Checklist */}
            <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between">
                <Label className="flex items-center gap-1.5 text-xs font-medium">
                  <CheckSquare className="h-3.5 w-3.5 text-primary" />
                  Subtarefas / Checklist ({checklist.length})
                </Label>
              </div>

              <div className="flex gap-2">
                <Input
                  value={newChecklistText}
                  onChange={(e) => setNewChecklistText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddChecklistItem();
                    }
                  }}
                  placeholder="Adicionar subtarefa e pressionar Enter..."
                  className="h-8 text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 px-2.5"
                  onClick={handleAddChecklistItem}
                  disabled={!newChecklistText.trim()}
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>

              {checklist.length > 0 ? (
                <ul className="space-y-1.5 pt-1">
                  {checklist.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={item.done}
                        onChange={() =>
                          setChecklist((prev) =>
                            prev.map((c) =>
                              c.id === item.id ? { ...c, done: !c.done } : c,
                            ),
                          )
                        }
                        className="rounded border-input"
                      />
                      <span
                        className={
                          item.done
                            ? "flex-1 text-muted-foreground line-through"
                            : "flex-1 text-foreground"
                        }
                      >
                        {item.text}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setChecklist((prev) =>
                            prev.filter((c) => c.id !== item.id),
                          )
                        }
                        className="text-muted-foreground hover:text-destructive"
                        aria-label="Remover subtarefa"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {/* Observações */}
            <div className="space-y-1.5">
              <Label htmlFor="adapto-task-desc">Observações (opcional)</Label>
              <Textarea
                id="adapto-task-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Detalhes, contexto da conversa, instruções de encaminhamento..."
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    Salvando...
                  </>
                ) : editingTask ? (
                  "Salvar alterações"
                ) : (
                  "Criar tarefa"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal reutilizado da Agenda para criar e já vincular uma mensagem agendada */}
      <ScheduleMessageDialog
        open={scheduleDialogOpen}
        onOpenChange={setScheduleDialogOpen}
        lockedContact={targetContact ?? contact}
        lockedConversationId={
          targetContact ? null : (conversationId ?? undefined)
        }
        onSaved={(createdMsg) => {
          setScheduledMessages((prev) => [
            createdMsg,
            ...prev.filter((m) => m.id !== createdMsg.id),
          ]);
          setScheduledMessageId(createdMsg.id);
          if (!contact && createdMsg.contact) {
            setContact(createdMsg.contact);
          }
          if (taskType === "reminder") {
            setTaskType("scheduled_action");
          }
          toast.success("Mensagem agendada vinculada à tarefa!");
        }}
      />
    </>
  );
}
