"use client";

import { useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  ArrowRight,
  Bell,
  Briefcase,
  Calendar,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  Clock,
  ExternalLink,
  Forward,
  Loader2,
  MessageSquareQuote,
  Pencil,
  PlayCircle,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  User,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import {
  formatReminderOffsetLabel,
  normalizeScheduledAttachments,
} from "@/adapto/agenda/rules";
import { ScheduleMessageDialog } from "@/adapto/agenda/components/schedule-message-dialog";
import {
  formatTaskDueBadge,
  getChecklistProgress,
  TASK_PRIORITY_META,
  TASK_STATUS_META,
  TASK_TYPE_META,
} from "../rules";
import type { Task, TaskChecklistItem, TaskStatus } from "../types";

interface TaskDetailDialogProps {
  task: Task | null;
  onClose: () => void;
  onEdit: (task: Task) => void;
  onMutated: (updatedTask?: Task) => void;
}

export function TaskDetailDialog({
  task,
  onClose,
  onEdit,
  onMutated,
}: TaskDetailDialogProps) {
  const canEdit = useCan("send-messages");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [localChecklist, setLocalChecklist] = useState<
    TaskChecklistItem[] | null
  >(null);
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);

  if (!task) return null;

  const activeChecklist = localChecklist ?? task.checklist;
  const typeMeta = TASK_TYPE_META[task.task_type];
  const priorityMeta = TASK_PRIORITY_META[task.priority];
  const statusMeta = TASK_STATUS_META[task.status];
  const dueBadge = formatTaskDueBadge(task.due_at, task.status);
  const progress = getChecklistProgress(activeChecklist);

  const contactLabel =
    task.contact?.name ||
    task.contact?.phone ||
    task.contact?.wa_username ||
    null;
  const targetLabel =
    task.target_contact?.name ||
    task.target_contact?.phone ||
    task.target_contact?.wa_username ||
    null;

  const updateStatus = async (nextStatus: TaskStatus) => {
    setBusyAction(nextStatus);
    try {
      const res = await fetch(`/api/adapto/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível atualizar o status.");
        return;
      }
      toast.success(
        nextStatus === "completed"
          ? "Tarefa concluída!"
          : nextStatus === "in_progress"
            ? "Tarefa marcada em andamento."
            : nextStatus === "cancelled"
              ? "Tarefa cancelada."
              : "Tarefa reaberta.",
      );
      setLocalChecklist(null);
      onMutated(json.task as Task);
      if (nextStatus === "completed" || nextStatus === "cancelled") {
        onClose();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const toggleChecklistItem = async (itemId: string) => {
    if (!canEdit) return;
    const next = activeChecklist.map((c) =>
      c.id === itemId ? { ...c, done: !c.done } : c,
    );
    setLocalChecklist(next);
    try {
      const res = await fetch(`/api/adapto/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checklist: next }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLocalChecklist(null);
        toast.error(json?.error || "Falha ao atualizar checklist.");
        return;
      }
      onMutated(json.task as Task);
    } catch {
      setLocalChecklist(null);
      toast.error("Erro de rede ao atualizar checklist.");
    }
  };

  const handleForwardNow = async () => {
    if (!task.source_message_id || !task.target_contact_id) return;
    setBusyAction("forward");
    try {
      const target = task.target_conversation_id
        ? {
            kind: "conversation" as const,
            conversation_id: task.target_conversation_id,
          }
        : { kind: "contact" as const, contact_id: task.target_contact_id };

      const res = await fetch("/api/adapto/messages/forward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message_ids: [task.source_message_id],
          targets: [target],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(
          json?.error || "Não foi possível encaminhar a mensagem agora.",
        );
        return;
      }
      toast.success(
        `Mensagem encaminhada para ${targetLabel ?? "o lead de destino"}!`,
      );
      if (task.status !== "completed") {
        await updateStatus("completed");
      }
    } catch {
      toast.error("Erro de rede ao encaminhar mensagem.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendScheduledNow = async () => {
    if (!task.scheduled_message) return;
    setBusyAction("send_sched");
    try {
      const res = await fetch(
        `/api/adapto/agenda/messages/${task.scheduled_message.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "send_now" }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Falha ao enviar mensagem agendada.");
        return;
      }
      toast.success("Mensagem agendada enviada pelo WhatsApp!");
      onMutated();
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    setBusyAction("delete");
    try {
      const res = await fetch(`/api/adapto/tasks/${task.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        toast.error("Não foi possível excluir a tarefa.");
        return;
      }
      toast.success("Tarefa excluída.");
      setLocalChecklist(null);
      onMutated();
      onClose();
    } finally {
      setBusyAction(null);
    }
  };

  const handleBindCreatedScheduledMessage = async (msgId: string) => {
    try {
      const res = await fetch(`/api/adapto/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduled_message_id: msgId }),
      });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        toast.success("Mensagem agendada atrelada à tarefa!");
        onMutated(json.task as Task);
      }
    } catch {
      // silencioso
    }
  };

  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => {
          if (!o) {
            setLocalChecklist(null);
            onClose();
          }
        }}
      >
        <DialogContent className="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-xl flex-col overflow-x-hidden overflow-y-auto sm:max-w-xl">
          <DialogHeader className="min-w-0 pr-8">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className={typeMeta.badgeClass}>
                {typeMeta.label}
              </Badge>
              <Badge variant="outline" className={priorityMeta.badgeClass}>
                Prioridade {priorityMeta.label}
              </Badge>
              <Badge variant="outline" className={statusMeta.badgeClass}>
                {statusMeta.label}
              </Badge>
              {dueBadge.tone === "overdue" ? (
                <Badge
                  variant="outline"
                  className="border-destructive/30 bg-destructive/10 text-destructive"
                >
                  {dueBadge.label}
                </Badge>
              ) : null}
            </div>
            <DialogTitle className="pt-1 text-lg">{task.title}</DialogTitle>
          </DialogHeader>

          <div className="space-y-3 text-sm">
            {/* Prazo + Lembrete */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-primary" />
                <span className="font-medium text-foreground">
                  {task.due_at
                    ? format(
                        new Date(task.due_at),
                        "EEEE, dd 'de' MMMM 'às' HH:mm",
                        { locale: ptBR },
                      )
                    : "Sem prazo definido"}
                </span>
              </span>
              {task.reminder_minutes_before !== null ? (
                <span className="inline-flex items-center gap-1">
                  <Bell className="h-3.5 w-3.5 text-primary" />
                  {formatReminderOffsetLabel(task.reminder_minutes_before)}
                  {task.reminder_sent_at ? " (enviado)" : ""}
                </span>
              ) : null}
              {task.assignee ? (
                <span className="inline-flex items-center gap-1">
                  <User className="h-3.5 w-3.5" />
                  Resp.:{" "}
                  <strong className="font-medium text-foreground">
                    {task.assignee.full_name || task.assignee.email}
                  </strong>
                </span>
              ) : null}
            </div>

            {/* Observações */}
            {task.description ? (
              <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm whitespace-pre-wrap text-foreground">
                {task.description}
              </div>
            ) : null}

            {/* Mensagem de origem */}
            {task.source_message_preview ? (
              <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs">
                <MessageSquareQuote className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-foreground">
                    Mensagem de referência
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">
                    {task.source_message_preview}
                  </p>
                </div>
              </div>
            ) : null}

            {/* Origem / Chat vinculado + Destino (Encaminhamento) */}
            {contactLabel || targetLabel ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
                {contactLabel ? (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <p className="text-[11px] text-muted-foreground">
                          {targetLabel ? "Origem" : "Contato / Chat vinculado"}
                        </p>
                        <p className="truncate text-sm font-medium text-foreground">
                          {contactLabel}
                        </p>
                      </div>
                    </div>
                    {task.conversation_id ? (
                      <Link
                        href={`/inbox?c=${task.conversation_id}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                      >
                        Abrir chat
                        <ExternalLink className="h-3 w-3" />
                      </Link>
                    ) : null}
                  </div>
                ) : null}

                {targetLabel ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <ArrowRight className="h-4 w-4 shrink-0 text-violet-500" />
                      <div className="min-w-0">
                        <p className="text-[11px] text-violet-600 dark:text-violet-400">
                          Encaminhar para
                        </p>
                        <p className="truncate text-sm font-medium text-foreground">
                          {targetLabel}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {canEdit &&
                      task.source_message_id &&
                      task.target_contact_id ? (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 gap-1 px-2.5 text-xs"
                          disabled={busyAction !== null}
                          onClick={() => void handleForwardNow()}
                        >
                          {busyAction === "forward" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Forward className="h-3.5 w-3.5" />
                          )}
                          Encaminhar agora
                        </Button>
                      ) : null}
                      {task.target_conversation_id ? (
                        <Link
                          href={`/inbox?c=${task.target_conversation_id}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                        >
                          Chat destino
                          <ExternalLink className="h-3 w-3" />
                        </Link>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Mensagem agendada vinculada */}
            <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/5 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400">
                  <CalendarClock className="h-4 w-4" />
                  Mensagem agendada
                </span>
                {task.scheduled_message ? (
                  <div className="flex items-center gap-1.5">
                    {canEdit && task.scheduled_message.status === "pending" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 px-2 text-xs"
                        disabled={busyAction !== null}
                        onClick={() => void handleSendScheduledNow()}
                      >
                        {busyAction === "send_sched" ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Send className="h-3 w-3" />
                        )}
                        Enviar agora
                      </Button>
                    ) : null}
                    <Link
                      href="/agenda"
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
                    >
                      Agenda
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  </div>
                ) : canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={() => setScheduleDialogOpen(true)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Agendar e vincular
                  </Button>
                ) : null}
              </div>

              {task.scheduled_message ? (
                <div className="mt-2 space-y-1 text-xs">
                  <p className="font-medium text-foreground">
                    {format(
                      new Date(task.scheduled_message.scheduled_for),
                      "dd/MM/yyyy 'às' HH:mm",
                      { locale: ptBR },
                    )}{" "}
                    ·{" "}
                    <span className="uppercase">
                      {task.scheduled_message.status}
                    </span>
                  </p>
                  <p className="line-clamp-3 whitespace-pre-wrap text-muted-foreground">
                    {task.scheduled_message.content_text ||
                      task.scheduled_message.filename ||
                      `[${task.scheduled_message.message_type}]`}
                  </p>
                  {normalizeScheduledAttachments(task.scheduled_message).length >
                  0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      {
                        normalizeScheduledAttachments(task.scheduled_message)
                          .length
                      }{" "}
                      anexo(s) programado(s)
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Nenhuma mensagem agendada vinculada a esta tarefa.
                </p>
              )}
            </div>

            {/* Compromisso da Agenda & Negócio */}
            {task.agenda_event || task.deal ? (
              <div className="flex flex-wrap gap-2">
                {task.agenda_event ? (
                  <Link
                    href={`/agenda?event=${task.agenda_event.id}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-xs font-medium text-foreground hover:border-primary/40"
                  >
                    <Calendar className="h-3.5 w-3.5 text-primary" />
                    {task.agenda_event.title} (
                    {format(
                      new Date(task.agenda_event.starts_at),
                      "dd/MM HH:mm",
                      { locale: ptBR },
                    )}
                    )
                  </Link>
                ) : null}
                {task.deal ? (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-xs text-foreground">
                    <Briefcase className="h-3.5 w-3.5 text-muted-foreground" />
                    Negócio: <strong>{task.deal.title}</strong>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Checklist interativo */}
            {activeChecklist.length > 0 ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex items-center justify-between text-xs font-medium text-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckSquare className="h-3.5 w-3.5 text-primary" />
                    Subtarefas
                  </span>
                  <span className="text-muted-foreground">
                    {progress.done}/{progress.total} concluídas
                  </span>
                </div>
                <ul className="space-y-1.5">
                  {activeChecklist.map((item) => (
                    <li key={item.id}>
                      <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-muted/40">
                        <input
                          type="checkbox"
                          checked={item.done}
                          disabled={!canEdit}
                          onChange={() => void toggleChecklistItem(item.id)}
                          className="rounded border-input"
                        />
                        <span
                          className={cn(
                            "flex-1",
                            item.done
                              ? "text-muted-foreground line-through"
                              : "text-foreground",
                          )}
                        >
                          {item.text}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          {canEdit ? (
            <DialogFooter className="flex-wrap gap-2 sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={busyAction !== null}
                onClick={() => void handleDelete()}
              >
                {busyAction === "delete" ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="mr-1 h-4 w-4" />
                )}
                Excluir
              </Button>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => {
                    onClose();
                    onEdit(task);
                  }}
                >
                  <Pencil className="mr-1 h-3.5 w-3.5" />
                  Editar
                </Button>

                {task.status === "pending" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void updateStatus("in_progress")}
                  >
                    <PlayCircle className="mr-1 h-3.5 w-3.5" />
                    Em andamento
                  </Button>
                ) : null}

                {task.status === "pending" || task.status === "in_progress" ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void updateStatus("cancelled")}
                    >
                      <XCircle className="mr-1 h-3.5 w-3.5" />
                      Cancelar
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void updateStatus("completed")}
                    >
                      {busyAction === "completed" ? (
                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                      )}
                      Concluir
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyAction !== null}
                    onClick={() => void updateStatus("pending")}
                  >
                    <RotateCcw className="mr-1 h-3.5 w-3.5" />
                    Reabrir
                  </Button>
                )}
              </div>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>

      <ScheduleMessageDialog
        open={scheduleDialogOpen}
        onOpenChange={setScheduleDialogOpen}
        lockedContact={task.target_contact ?? task.contact ?? undefined}
        lockedConversationId={
          task.target_conversation_id ?? task.conversation_id ?? undefined
        }
        onSaved={(createdMsg) => {
          void handleBindCreatedScheduledMessage(createdMsg.id);
        }}
      />
    </>
  );
}
