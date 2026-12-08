'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';

interface CatalogState {
  /** Quantos campos ativos existem para a conta. */
  total: number;
  loading: boolean;
}

// A contagem é da CONTA, não do contato — e a barra lateral remonta a
// cada troca de conversa. Cachear por conta evita um round-trip por
// clique na lista: sem isso, abrir 20 conversas seguidas dispara 20
// contagens idênticas.
const cache = new Map<string, number>();
const inflight = new Map<string, Promise<number>>();

async function countActiveFields(accountId: string): Promise<number> {
  const cached = cache.get(accountId);
  if (cached !== undefined) return cached;

  const pending = inflight.get(accountId);
  if (pending) return pending;

  const request = (async () => {
    try {
      const supabase = createClient();
      const { count, error } = await supabase
        .from('custom_fields')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .eq('is_active', true);
      if (error) return 0;
      const total = count ?? 0;
      cache.set(accountId, total);
      return total;
    } catch {
      return 0;
    } finally {
      inflight.delete(accountId);
    }
  })();

  inflight.set(accountId, request);
  return request;
}

/**
 * Diz se a barra lateral deve oferecer a aba "Dados do lead".
 *
 * Sem catálogo, a aba só acrescentaria altura e um clique para uma
 * tela vazia — nesse caso a barra volta ao layout antigo, sem abas.
 * O editor de Configurações invalida o cache (`invalidateLeadFieldsCatalog`)
 * ao criar/arquivar campo, para a aba aparecer sem recarregar a página.
 */
export function useLeadFieldsCatalog(): CatalogState {
  const { accountId } = useAuth();
  const [state, setState] = useState<CatalogState>({ total: 0, loading: true });

  useEffect(() => {
    if (!accountId) return;

    let cancelled = false;
    void countActiveFields(accountId).then((total) => {
      if (!cancelled) setState({ total, loading: false });
    });

    return () => {
      cancelled = true;
    };
  }, [accountId]);

  // Sem conta não há o que buscar: derivar aqui evita um setState
  // síncrono dentro do efeito (cascata de render) para um estado que
  // já é conhecido no render.
  if (!accountId) return { total: 0, loading: false };
  return state;
}

/** Chamado depois de criar, arquivar, restaurar ou excluir um campo. */
export function invalidateLeadFieldsCatalog(accountId?: string | null): void {
  if (accountId) cache.delete(accountId);
  else cache.clear();
}
