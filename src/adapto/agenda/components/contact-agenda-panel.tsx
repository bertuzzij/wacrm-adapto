"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Plus,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import type { Contact } from "@/types";
import { EVENT_TYPE_META } from "../rules";
import type { AgendaEvent, ScheduledMessage } from "../types";
import { useAgendaRealtime } from "../hooks/use-agenda-realtime";
import { AgendaEventDialog } from "./agenda-event-dialog";
import { ScheduleMessageDialog } from "./schedule-message-dialog";

interface ContactAgendaPanelProps {
  contact: Contact;
}

export function ContactAgendaPanel({ contact }: ContactAgendaPanelProps) {
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const [events, setEvents] = useState<AgendaEvent[]>([]);
  const [messages, setMessages] = useState<ScheduledMessage[]>([]);
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [msgDialogOpen, setMsgDialogOpen] = useState(false);

  const load = useCallback(async () => {
    if (!accountId || !contact?.id) return;
    try {
      const [evRes, msgRes] = await Promise.all([
        fetch(
          `/api/adapto/agenda/events?contact_id=${encodeURIComponent(contact.id)}&status=scheduled&limit=5`,
        ),
        fetch(
          `/api/adapto/agenda/messages?contact_id=${encodeURIComponent(contact.id)}&status=pending&limit=5`,
        ),
      ]);
      if (evRes.ok) {
        const json = await evRes.json().catch(() => ({}));
        setEvents((json.events ?? []) as AgendaEvent[]);
      }
      if (msgRes.ok) {
        const json = await msgRes.json().catch(() => ({}));
        setMessages((json.messages ?? []) as ScheduledMessage[]);
      }
    } catch {
      // Painel auxiliar silencioso
    }
  }, [accountId, contact?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useAgendaRealtime({
    accountId,
    events: true,
    messages: true,
    onChanged: load,
  });

  const contactSummary = {
    id: contact.id,
    name: contact.name ?? null,
    phone: contact.phone ?? null,
    wa_username: contact.wa_username ?? null,
    avatar_url: contact.avatar_url ?? null,
  };

  return (
    <div>
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <CalendarDays className="h-3 w-3" />
          Agenda
        </div>
        <Link
          href="/agenda"
          className="text-[11px] font-medium text-primary hover:underline"
        >
          Ver tudo
        </Link>
      </div>

      {canEdit ? (
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setEventDialogOpen(true)}
            className="flex items-center justify-center gap-1 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
          >
            <CalendarPlus className="h-3 w-3 text-primary" />
            Compromisso
          </button>
          <button
            type="button"
            onClick={() => setMsgDialogOpen(true)}
            className="flex items-center justify-center gap-1 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
          >
            <Plus className="h-3 w-3 text-indigo-500" />
            Agendar msg
          </button>
        </div>
      ) : null}

      <div className="mt-2.5 space-y-1.5">
        {events.length === 0 && messages.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">
            Nenhum compromisso ou envio agendado.
          </p>
        ) : (
          <>
            {events.map((ev) => {
              const meta = EVENT_TYPE_META[ev.event_type];
              return (
                <Link
                  key={ev.id}
                  href={`/agenda?event=${ev.id}`}
                  className="block rounded-lg border border-border bg-muted/20 px-2.5 py-2 transition-colors hover:border-primary/40"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {ev.title}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {format(new Date(ev.starts_at), "dd/MM 'às' HH:mm", {
                      locale: ptBR,
                    })}
                  </p>
                </Link>
              );
            })}

            {messages.map((msg) => (
              <Link
                key={msg.id}
                href="/agenda"
                className="block rounded-lg border border-indigo-500/20 bg-indigo-500/5 px-2.5 py-2 transition-colors hover:border-indigo-500/40"
              >
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                  <CalendarClock className="h-3 w-3 shrink-0" />
                  <span>
                    Envio em{" "}
                    {format(new Date(msg.scheduled_for), "dd/MM 'às' HH:mm", {
                      locale: ptBR,
                    })}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {msg.content_text || msg.filename || `[${msg.message_type}]`}
                </p>
              </Link>
            ))}
          </>
        )}
      </div>

      <AgendaEventDialog
        open={eventDialogOpen}
        onOpenChange={setEventDialogOpen}
        lockedContact={contactSummary}
        onSaved={() => void load()}
      />

      <ScheduleMessageDialog
        open={msgDialogOpen}
        onOpenChange={setMsgDialogOpen}
        lockedContact={contactSummary}
        onSaved={() => void load()}
      />
    </div>
  );
}
