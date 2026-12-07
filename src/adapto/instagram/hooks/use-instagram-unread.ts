'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';

/**
 * Soma de pendências do canal Instagram para o badge discreto na sidebar:
 * conversas de DM com `unread_count > 0` + comentários `pending`.
 *
 * Falha silenciosamente (retorna 0) caso a migration 090 ainda não tenha
 * sido aplicada no banco, garantindo zero impacto na navegação atual.
 */
export function useInstagramPendingCount(): number {
  const { accountId } = useAuth();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!accountId) {
      return;
    }

    let cancelled = false;
    const supabase = createClient();

    const refresh = async () => {
      try {
        const [dmRes, commentRes] = await Promise.all([
          supabase
            .from('adapto_instagram_conversations')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .gt('unread_count', 0),
          supabase
            .from('adapto_instagram_comments')
            .select('id', { count: 'exact', head: true })
            .eq('account_id', accountId)
            .eq('is_from_business', false)
            .eq('status', 'pending'),
        ]);

        if (cancelled) return;
        if (dmRes.error || commentRes.error) {
          setCount(0);
          return;
        }
        setCount((dmRes.count ?? 0) + (commentRes.count ?? 0));
      } catch {
        if (!cancelled) setCount(0);
      }
    };

    void refresh();

    const channel = supabase
      .channel(`adapto-ig-badge-${accountId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'adapto_instagram_conversations',
          filter: `account_id=eq.${accountId}`,
        },
        () => void refresh(),
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'adapto_instagram_comments',
          filter: `account_id=eq.${accountId}`,
        },
        () => void refresh(),
      )
      .subscribe();

    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [accountId]);

  return accountId ? count : 0;
}
