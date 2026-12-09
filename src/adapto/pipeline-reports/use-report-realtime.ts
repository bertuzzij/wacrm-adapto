'use client';

import { useEffect, useId, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';

interface UseReportRealtimeOptions {
  /** Conta do usuário; sem ela o relatório não carrega. */
  accountId: string | null | undefined;
  /** Reação debounced — o relatório é uma RPC, não vale martelar. */
  onChange: () => void;
  enabled?: boolean;
}

/**
 * Mantém o relatório vivo enquanto a tela está aberta.
 *
 * Escuta três tabelas que mudam os números:
 *   * `deals`                  — criação, mudança de status, arquivamento
 *   * `adapto_deal_stage_events` — cada transição de etapa
 *   * `pipelines`              — ligar/desligar a regra de arquivamento
 *
 * O nome do canal usa `useId()` porque `supabase-js` deduplica canais
 * PELO NOME: dois consumidores no mesmo nome derrubam a página (já
 * pago nesta base). O debounce de 500ms coalesce os eventos de um
 * arrastar de card.
 */
export function useReportRealtime({
  accountId,
  onChange,
  enabled = true,
}: UseReportRealtimeOptions) {
  const suffix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!accountId || !enabled) return;
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onChangeRef.current();
      }, 500);
    };

    const channel = supabase
      .channel(`adapto-pipeline-report-${accountId}-${suffix}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'deals',
          filter: `account_id=eq.${accountId}`,
        },
        schedule,
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'adapto_deal_stage_events',
          filter: `account_id=eq.${accountId}`,
        },
        schedule,
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'pipelines',
          filter: `account_id=eq.${accountId}`,
        },
        schedule,
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [accountId, enabled, suffix]);
}
