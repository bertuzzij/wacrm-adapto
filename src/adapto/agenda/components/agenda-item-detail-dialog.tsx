"use client";

import { useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  AlertTriangle,
  Bell,
  Briefcase,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  RefreshCw,
  Repeat,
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
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useCan } from "@/hooks/use-can";
import {
  canCancelScheduledMessage,
  canEditScheduledMessage,
  EVENT_TYPE_META,
  formatRecurrenceLabel,
  formatReminderOffsetLabel,
  normalizeScheduledAttachments,
} from "../rules";
import type { AgendaEvent, AgendaFeedItem, ScheduledMessage } from "../types";

interface AgendaItemDetailDialogProps {
  item: AgendaFeedItem | null;
  onClose: () => void;
  onEditEvent: (event: AgendaEvent) => void;
  onEditMessage: (message: ScheduledMessage) => void;
  onMutated: () => void;
}

const MESSAGE_STATUS_BADGE: Record<
  ScheduledMessage["status"],
  { label: string; className: string }
> = {
  pending: {
    label: "Agendada",
    className:
      "border-primary/30 bg-primary/10 text-primary",
  },
  sending: {
    label: "Enviando...",
    className:
      "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400",
  },
  sent: {
    label: "Enviada",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  failed: {
    label: "Falhou",
    className:
      "border-destructive/30 bg-destructive/10 text-destructive",
  },
  cancelled: {
    label: "Cancelada",
    className: "border-border bg-muted text-muted-foreground",
  },
};

const EVENT_STATUS_BADGE: Record<
  AgendaEvent["status"],
  { label: string; className: string }
> = {
  scheduled: {
    label: "Agendado",
    className: "border-primary/30 bg-primary/10 text-primary",
  },
  completed: {
    label: "Concluído",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  cancelled: {
    label: "Cancelado",
    className: "border-border bg-muted text-muted-foreground",
  },
};

const CANCEL_REASON_LABEL: Record<string, string> = {
  contact_replied: "Cancelada automaticamente porque o cliente respondeu antes",
  user_cancelled: "Cancelada manualmente",
  conversation_deleted: "Conversa removida",
};

export function AgendaItemDetailDialog({
  item,
  onClose,
  onEditEvent,
  onEditMessage,
  onMutated,
}: AgendaItemDetailDialogProps) {
  const canEdit = useCan("send-messages");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  if (!item || item.kind === "task") return null;

  const runEventStatus = async (
    eventId: string,
    status: AgendaEvent["status"],
  ) => {
    setBusyAction(status);
    try {
      const res = await fetch(`/api/adapto/agenda/events/${eventId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível atualizar o compromisso.");
        return;
      }
      toast.success(
        status === "completed"
          ? "Compromisso concluído!"
          : status === "cancelled"
            ? "Compromisso cancelado."
            : "Compromisso reaberto.",
      );
      onMutated();
      onClose();
    } finally {
      setBusyAction(null);
    }
  };

  const runDeleteEvent = async (eventId: string) => {
    setBusyAction("delete");
    try {
      const res = await fetch(`/api/adapto/agenda/events/${eventId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        toast.error("Não foi possível excluir o compromisso.");
        return;
      }
      toast.success("Compromisso excluído.");
      onMutated();
      onClose();
    } finally {
      setBusyAction(null);
    }
  };

  const runMessageAction = async (
    messageId: string,
    action: "send_now" | "retry" | "cancel",
  ) => {
    setBusyAction(action);
    try {
      const res = await fetch(`/api/adapto/agenda/messages/${messageId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível concluir a ação.");
        onMutated();
        return;
      }
      toast.success(
        action === "cancel"
          ? "Agendamento cancelado."
          : "Mensagem enviada pelo WhatsApp!",
      );
      onMutated();
      onClose();
    } finally {
      setBusyAction(null);
    }
  };

  const runDeleteMessage = async (messageId: string) => {
    setBusyAction("delete");
    try {
      const res = await fetch(`/api/adapto/agenda/messages/${messageId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        toast.error("Não foi possível excluir o agendamento.");
        return;
      }
      toast.success("Agendamento excluído.");
      onMutated();
      onClose();
    } finally {
      setBusyAction(null);
    }
  };

  if (item.kind === "event") {
    const ev = item.event;
    const typeMeta = EVENT_TYPE_META[ev.event_type];
    const statusBadge = EVENT_STATUS_BADGE[ev.status];
    const contactLabel =
      ev.contact?.name || ev.contact?.phone || ev.contact?.wa_username || null;

    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-lg flex-col overflow-x-hidden overflow-y-auto sm:max-w-lg">
          <DialogHeader className="min-w-0 pr-8">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={typeMeta.badgeClass}>
                {typeMeta.label}
              </Badge>
              <Badge variant="outline" className={statusBadge.className}>
                {statusBadge.label}
              </Badge>
            </div>
            <DialogTitle className="pt-1 text-lg">{ev.title}</DialogTitle>
          </DialogHeader>

          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Calendar className="h-4 w-4 shrink-0 text-primary" />
              <span className="text-foreground">
                {format(new Date(ev.starts_at), "EEEE, dd 'de' MMMM 'às' HH:mm", {
                  locale: ptBR,
                })}
                {ev.ends_at && !ev.all_day
                  ? ` – ${format(new Date(ev.ends_at), "HH:mm")}`
                  : ev.all_day
                    ? " (Dia inteiro)"
                    : ""}
              </span>
            </div>

            {contactLabel ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {contactLabel}
                    </p>
                    {ev.contact?.name && ev.contact?.phone ? (
                      <p className="text-xs text-muted-foreground">
                        {ev.contact.phone}
                      </p>
                    ) : null}
                  </div>
                </div>
                {ev.conversation_id ? (
                  <Link
                    href={`/inbox?c=${ev.conversation_id}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                  >
                    Abrir chat
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                ) : null}
              </div>
            ) : null}

            {ev.deal ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Briefcase className="h-3.5 w-3.5 shrink-0" />
                <span>Negócio:</span>
                <span className="font-medium text-foreground">{ev.deal.title}</span>
              </div>
            ) : null}

            {ev.assignee ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <User className="h-3.5 w-3.5 shrink-0" />
                <span>Responsável:</span>
                <span className="font-medium text-foreground">
                  {ev.assignee.full_name || ev.assignee.email}
                </span>
              </div>
            ) : null}

            {ev.description ? (
              <div className="rounded-lg border border-border bg-muted/20 p-3 text-sm whitespace-pre-wrap text-foreground">
                {ev.description}
              </div>
            ) : null}

            {/* Lembretes */}
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Bell className="h-3.5 w-3.5 text-primary" />
                  Lembrete equipe
                </span>
                <span className="font-medium text-foreground">
                  {formatReminderOffsetLabel(ev.reminder_minutes_before)}
                  {ev.reminder_sent_at ? " (enviado)" : ""}
                </span>
              </div>
              {ev.whatsapp_reminder_enabled ? (
                <div className="space-y-1 border-t border-border pt-1.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <MessageSquare className="h-3.5 w-3.5 text-emerald-500" />
                      Lembrete WhatsApp cliente
                    </span>
                    <span className="font-medium text-foreground">
                      {formatReminderOffsetLabel(
                        ev.whatsapp_reminder_minutes_before,
                      )}{" "}
                      · {ev.whatsapp_reminder_status}
                    </span>
                  </div>
                  {ev.whatsapp_reminder_error ? (
                    <p className="text-destructive">
                      Erro: {ev.whatsapp_reminder_error}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {canEdit ? (
            <DialogFooter className="flex-wrap gap-2 sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={busyAction !== null}
                onClick={() => void runDeleteEvent(ev.id)}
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
                    onEditEvent(ev);
                  }}
                >
                  <Pencil className="mr-1 h-3.5 w-3.5" />
                  Editar
                </Button>
                {ev.status === "scheduled" ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void runEventStatus(ev.id, "cancelled")}
                    >
                      <XCircle className="mr-1 h-3.5 w-3.5" />
                      Cancelar
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void runEventStatus(ev.id, "completed")}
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
                    onClick={() => void runEventStatus(ev.id, "scheduled")}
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
    );
  }

  // Mensagem agendada
  const msg = item.message;
  const badge = MESSAGE_STATUS_BADGE[msg.status];
  const contactLabel =
    msg.contact?.name || msg.contact?.phone || msg.contact?.wa_username || "Contato";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-lg flex-col overflow-x-hidden overflow-y-auto sm:max-w-lg">
        <DialogHeader className="min-w-0 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className="border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
            >
              <CalendarClock className="mr-1 h-3 w-3" />
              Mensagem agendada
            </Badge>
            <Badge variant="outline" className={badge.className}>
              {badge.label}
            </Badge>
            {msg.recurrence !== "none" ? (
              <Badge variant="outline" className="gap-1">
                <Repeat className="h-3 w-3" />
                {formatRecurrenceLabel(msg.recurrence, msg.recurrence_interval)}
              </Badge>
            ) : null}
          </div>
          <DialogTitle className="pt-1 text-base">
            Envio para {contactLabel}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Clock className="h-4 w-4 shrink-0 text-primary" />
            <span className="text-foreground">
              {format(new Date(msg.scheduled_for), "EEEE, dd 'de' MMMM 'às' HH:mm", {
                locale: ptBR,
              })}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <User className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <p className="truncate font-medium text-foreground">
                  {contactLabel}
                </p>
                {msg.contact?.name && msg.contact?.phone ? (
                  <p className="text-xs text-muted-foreground">
                    {msg.contact.phone}
                  </p>
                ) : null}
              </div>
            </div>
            {msg.conversation_id ? (
              <Link
                href={`/inbox?c=${msg.conversation_id}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
              >
                Abrir chat
                <ExternalLink className="h-3 w-3" />
              </Link>
            ) : null}
          </div>

          {/* Conteúdo */}
          {(() => {
            const msgAttachments = normalizeScheduledAttachments(msg);
            return (
              <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
                {msg.content_text ? (
                  <p className="whitespace-pre-wrap text-sm text-foreground">
                    {msg.content_text}
                  </p>
                ) : null}

                {msgAttachments.length > 0 ? (
                  <div className="space-y-2">
                    {msgAttachments.map((att, idx) => (
                      <div
                        key={`${att.media_url}-${idx}`}
                        className="rounded-md border border-border bg-card p-2"
                      >
                        {att.kind === "image" ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={att.media_url}
                            alt={att.filename ?? "Imagem agendada"}
                            className="max-h-48 rounded object-contain"
                          />
                        ) : att.kind === "audio" ? (
                          <div className="space-y-1">
                            <p className="text-xs font-medium text-muted-foreground">
                              {att.filename || "Áudio anexado"}
                            </p>
                            <audio
                              src={att.media_url}
                              controls
                              className="w-full"
                            />
                          </div>
                        ) : (
                          <a
                            href={att.media_url}
                            target="_blank"
                            rel="noreferrer"
                            className="flex min-w-0 items-center gap-2 text-xs font-medium text-primary hover:underline"
                          >
                            <Paperclip className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {att.filename || `Anexo (${att.kind})`}
                            </span>
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}

                {!msg.content_text && msgAttachments.length === 0 ? (
                  <p className="text-xs italic text-muted-foreground">
                    Sem texto.
                  </p>
                ) : null}
              </div>
            );
          })()}

          {msg.cancel_on_reply ? (
            <p className="text-xs text-muted-foreground">
              • Cancela automaticamente se o cliente responder antes do horário.
            </p>
          ) : null}

          {msg.cancel_reason ? (
            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {CANCEL_REASON_LABEL[msg.cancel_reason] ?? msg.cancel_reason}
            </div>
          ) : null}

          {msg.error_message ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{msg.error_message}</span>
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
              onClick={() => void runDeleteMessage(msg.id)}
            >
              {busyAction === "delete" ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="mr-1 h-4 w-4" />
              )}
              Excluir
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              {canEditScheduledMessage(msg.status) ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => {
                    onClose();
                    onEditMessage(msg);
                  }}
                >
                  <Pencil className="mr-1 h-3.5 w-3.5" />
                  Editar
                </Button>
              ) : null}

              {canCancelScheduledMessage(msg.status) ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runMessageAction(msg.id, "cancel")}
                >
                  {busyAction === "cancel" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <XCircle className="mr-1 h-3.5 w-3.5" />
                  )}
                  Cancelar envio
                </Button>
              ) : null}

              {msg.status === "pending" ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runMessageAction(msg.id, "send_now")}
                >
                  {busyAction === "send_now" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="mr-1 h-3.5 w-3.5" />
                  )}
                  Enviar agora
                </Button>
              ) : null}

              {msg.status === "failed" ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runMessageAction(msg.id, "retry")}
                >
                  {busyAction === "retry" ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1 h-3.5 w-3.5" />
                  )}
                  Reenviar agora
                </Button>
              ) : null}
            </div>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
