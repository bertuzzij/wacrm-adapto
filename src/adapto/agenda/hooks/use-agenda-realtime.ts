"use client";

import { useEffect, useId, useRef } from "react";
import { createClient } from "@/lib/supabase/client";

interface UseAgendaRealtimeOptions {
  accountId: string | null | undefined;
  /** Escutar compromissos (`adapto_agenda_events`). Padrão: true. */
  events?: boolean;
  /** Escutar mensagens agendadas (`adapto_scheduled_messages`). Padrão: true. */
  messages?: boolean;
  onChanged: () => void;
}

/**
 * Mantém a Agenda, o banner de mensagens agendadas da Inbox e o painel do
 * contato atualizados em tempo real via Supabase Realtime, com debounce de
 * 250ms para evitar tempestades de re-render durante lotes do disparador.
 */
export function useAgendaRealtime({
  accountId,
  events = true,
  messages = true,
  onChanged,
}: UseAgendaRealtimeOptions) {
  const channelSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const onChangedRef = useRef(onChanged);

  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  useEffect(() => {
    if (!accountId || (!events && !messages)) return;

    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onChangedRef.current();
      }, 250);
    };

    let channel = supabase.channel(`adapto-agenda-${accountId}-${channelSuffix}`);

    if (events) {
      channel = channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "adapto_agenda_events",
          filter: `account_id=eq.${accountId}`,
        },
        scheduleRefresh,
      );
    }

    if (messages) {
      channel = channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "adapto_scheduled_messages",
          filter: `account_id=eq.${accountId}`,
        },
        scheduleRefresh,
      );
    }

    channel.subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [accountId, events, messages, channelSuffix]);
}
