'use client';

import { useEffect, useState } from 'react';
import type { AccountRole } from '@/lib/auth/roles';

const POLL_MS = 60_000;

/**
 * Consulta periodicamente a contagem de erros em aberto para exibir o badge
 * na barra lateral (somente para owner/admin).
 */
export function useOpenErrorCount(role: AccountRole | null | undefined): number {
  const [count, setCount] = useState(0);
  const enabled = role === 'owner' || role === 'admin';

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }

    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/adapto/errors?summary=1', {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          summary?: { openCount?: number };
        };
        if (alive && typeof json.summary?.openCount === 'number') {
          setCount(json.summary.openCount);
        }
      } catch {
        // silencioso — badge é informativo
      }
    };

    void load();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
      }
    }, POLL_MS);

    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [enabled]);

  return count;
}
