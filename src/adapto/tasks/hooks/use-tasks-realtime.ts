"use client";

import { useEffect, useId, useRef } from "react";
import { createClient } from "@/lib/supabase/client";

interface UseTasksRealtimeOptions {
  accountId: string | null | undefined;
  onChanged: () => void;
}

/**
 * Mantém a lista de Tarefas, o badge da sidebar, a Agenda e o painel da Inbox
 * sincronizados em tempo real via Supabase Realtime (debounce 250ms).
 */
export function useTasksRealtime({
  accountId,
  onChanged,
}: UseTasksRealtimeOptions) {
  const channelSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const onChangedRef = useRef(onChanged);

  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  useEffect(() => {
    if (!accountId) return;

    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onChangedRef.current();
      }, 250);
    };

    const channel = supabase
      .channel(`adapto-tasks-${accountId}-${channelSuffix}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "adapto_tasks",
          filter: `account_id=eq.${accountId}`,
        },
        scheduleRefresh,
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [accountId, channelSuffix]);
}
