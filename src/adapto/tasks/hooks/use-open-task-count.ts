"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useTasksRealtime } from "./use-tasks-realtime";

const POLL_MS = 60_000;

/**
 * Retorna a contagem de tarefas acionáveis (atrasadas + vencendo hoje) para
 * exibir o badge ao lado do item "Tarefas" na barra lateral.
 */
export function useOpenTaskCount(): number {
  const { accountId } = useAuth();
  const [count, setCount] = useState(0);

  const load = useCallback(async () => {
    if (!accountId) return;
    try {
      const res = await fetch("/api/adapto/tasks?summary=1", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        summary?: { todayCount?: number };
      };
      if (typeof json.summary?.todayCount === "number") {
        setCount(json.summary.todayCount);
      }
    } catch {
      // Badge é puramente informativo
    }
  }, [accountId]);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    const run = async () => {
      try {
        const res = await fetch("/api/adapto/tasks?summary=1", {
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          summary?: { todayCount?: number };
        };
        if (alive && typeof json.summary?.todayCount === "number") {
          setCount(json.summary.todayCount);
        }
      } catch {
        // Badge é puramente informativo
      }
    };

    void run();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void run();
      }
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [accountId]);

  useTasksRealtime({
    accountId,
    onChanged: load,
  });

  return accountId ? count : 0;
}
