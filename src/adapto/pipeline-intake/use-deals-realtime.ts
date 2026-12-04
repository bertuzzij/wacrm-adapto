"use client";

import { useEffect, useId, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { useRealtimeBus } from "@/adapto/realtime/realtime-bus";
import type { Conversation } from "@/types";

interface UseDealsRealtimeOptions {
  accountId: string | null | undefined;
  pipelineId: string | null | undefined;
  onDealsChanged: () => void;
  onConversationUpdated?: (conversation: Conversation) => void;
}

/**
 * Keeps the Kanban board live without manual refreshes:
 * 1. Subscribes to Supabase Realtime `postgres_changes` on `deals` for the
 *    current account (debounced 250ms to coalesce rapid bursts).
 * 2. Reuses `RealtimeBusProvider`'s conversation stream to patch last message
 *    preview & unread counts in memory with zero extra queries.
 */
export function useDealsRealtime({
  accountId,
  pipelineId,
  onDealsChanged,
  onConversationUpdated,
}: UseDealsRealtimeOptions) {
  const channelSuffix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const bus = useRealtimeBus();

  const onDealsChangedRef = useRef(onDealsChanged);
  const onConversationUpdatedRef = useRef(onConversationUpdated);
  useEffect(() => {
    onDealsChangedRef.current = onDealsChanged;
    onConversationUpdatedRef.current = onConversationUpdated;
  }, [onDealsChanged, onConversationUpdated]);

  // 1. Deals table Realtime subscription
  useEffect(() => {
    if (!accountId || !pipelineId) return;
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onDealsChangedRef.current();
      }, 250);
    };

    const channel = supabase
      .channel(`adapto-deals-${accountId}-${channelSuffix}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "deals",
          filter: `account_id=eq.${accountId}`,
        },
        scheduleRefresh,
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [accountId, pipelineId, channelSuffix]);

  // 2. Conversation updates via the shared RealtimeBus
  useEffect(() => {
    if (!bus || !pipelineId) return;
    return bus.subscribeConversations((event) => {
      if (event.eventType === "UPDATE" || event.eventType === "INSERT") {
        onConversationUpdatedRef.current?.(event.new);
      }
    });
  }, [bus, pipelineId]);
}
