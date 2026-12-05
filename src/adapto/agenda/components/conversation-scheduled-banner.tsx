"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Loader2,
  Paperclip,
  Pencil,
  Repeat,
  Send,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { useAgendaRealtime } from "../hooks/use-agenda-realtime";
import { normalizeScheduledAttachments } from "../rules";
import { ScheduleMessageDialog } from "./schedule-message-dialog";
import type { ScheduledMessage } from "../types";

interface ConversationScheduledBannerProps {
  conversationId: string;
}

export function ConversationScheduledBanner({
  conversationId,
}: ConversationScheduledBannerProps) {
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const [items, setItems] = useState<ScheduledMessage[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);

  const load = useCallback(async () => {
    if (!accountId || !conversationId) return;
    try {
      const qs = new URLSearchParams({
        conversation_id: conversationId,
        status: "pending",
        limit: "20",
      });
      const res = await fetch(`/api/adapto/agenda/messages?${qs.toString()}`);
      if (!res.ok) return;
      const json = await res.json().catch(() => ({}));
      setItems((json.messages ?? []) as ScheduledMessage[]);
    } catch {
      // Silencioso: banner auxiliar
    }
  }, [accountId, conversationId]);

  useEffect(() => {
    setExpanded(false);
    void load();
  }, [load]);

  useAgendaRealtime({
    accountId,
    events: false,
    messages: true,
    onChanged: load,
  });

  if (items.length === 0) return null;

  const next = items[0];
  const nextWhen = format(new Date(next.scheduled_for), "dd/MM 'às' HH:mm", {
    locale: ptBR,
  });

  const handleAction = async (id: string, action: "send_now" | "cancel") => {
    setBusyId(id);
    try {
      const res = await fetch(`/api/adapto/agenda/messages/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Falha ao atualizar agendamento.");
        return;
      }
      toast.success(
        action === "send_now" ? "Mensagem enviada!" : "Agendamento cancelado.",
      );
      void load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="border-t border-border bg-indigo-500/5 px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-indigo-700 dark:text-indigo-300"
        >
          <CalendarClock className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium">
            {items.length === 1
              ? `1 mensagem agendada · ${nextWhen}`
              : `${items.length} mensagens agendadas · próxima em ${nextWhen}`}
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          )}
        </button>

        <Link
          href="/agenda"
          className="shrink-0 text-[11px] font-medium text-primary hover:underline"
        >
          Abrir Agenda
        </Link>
      </div>

      {expanded ? (
        <div className="mt-2 space-y-1.5 border-t border-indigo-500/20 pt-2">
          {items.map((msg) => {
            const isBusy = busyId === msg.id;
            return (
              <div
                key={msg.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-foreground">
                    <span>
                      {format(
                        new Date(msg.scheduled_for),
                        "dd/MM/yyyy 'às' HH:mm",
                        { locale: ptBR },
                      )}
                    </span>
                    {msg.recurrence !== "none" ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        <Repeat className="h-2.5 w-2.5" />
                        Recorrente
                      </span>
                    ) : null}
                    {(() => {
                      const atts = normalizeScheduledAttachments(msg);
                      if (atts.length === 0) return null;
                      return (
                        <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                          <Paperclip className="h-2.5 w-2.5" />
                          {atts.length === 1
                            ? atts[0].kind
                            : `${atts.length} anexos`}
                        </span>
                      );
                    })()}
                    {msg.cancel_on_reply ? (
                      <span className="rounded bg-amber-500/10 px-1 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                        Cancela se responder
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {msg.content_text || msg.filename || `[${msg.message_type}]`}
                  </p>
                </div>

                {canEdit ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0"
                      title="Enviar agora"
                      disabled={isBusy}
                      onClick={() => void handleAction(msg.id, "send_now")}
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5 text-primary" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0"
                      title="Editar"
                      disabled={isBusy}
                      onClick={() => setEditing(msg)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-destructive hover:text-destructive"
                      title="Cancelar agendamento"
                      disabled={isBusy}
                      onClick={() => void handleAction(msg.id, "cancel")}
                    >
                      <XCircle className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <ScheduleMessageDialog
        open={Boolean(editing)}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
        editingMessage={editing}
        lockedConversationId={conversationId}
        onSaved={() => {
          setEditing(null);
          void load();
        }}
      />
    </div>
  );
}
