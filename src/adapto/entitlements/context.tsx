'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from '@/hooks/use-auth';
import {
  buildEntitlements,
  isAccountPlan,
  type AccountEntitlements,
  type AccountPlan,
  type ModuleKey,
  type ModuleOverrides,
  type ResolvedModules,
} from './modules';

interface EntitlementsContextValue {
  plan: AccountPlan;
  overrides: ModuleOverrides;
  modules: ResolvedModules;
  loading: boolean;
  hasModule: (key: ModuleKey) => boolean;
  refresh: () => Promise<void>;
}

const DEFAULT_ENTITLEMENTS: AccountEntitlements = buildEntitlements('basic');

const EntitlementsContext = createContext<EntitlementsContextValue | null>(null);

export function EntitlementsProvider({ children }: { children: ReactNode }) {
  const { accountId, profileLoading } = useAuth();
  // O par (conta, entitlements) fica junto de propósito: quando a conta
  // muda, o valor antigo não pode vazar para a UI nova — o render deriva
  // o fallback até a resposta da conta atual chegar.
  const [stored, setStored] = useState<{
    accountId: string;
    entitlements: AccountEntitlements;
  } | null>(null);
  const [loading, setLoading] = useState(true);

  // Conta da última requisição — uma resposta atrasada de outra conta
  // (troca de login) não pode pintar a UI da atual.
  const requestedAccountRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!accountId) return;

    requestedAccountRef.current = accountId;

    // Falha de leitura NÃO é "plano básico": pode ser deploy em andamento,
    // dev server recompilando ou rede oscilando. Antes, um único 500/404
    // deixava a sidebar sem Pipelines/Fluxos/IA até o próximo reload —
    // parecia que a conta tinha mudado de plano. Tentamos de novo algumas
    // vezes antes de assumir o fallback conservador.
    const RETRY_DELAYS_MS = [800, 2000, 4000];

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const res = await fetch('/api/adapto/entitlements', {
          cache: 'no-store',
        });
        if (requestedAccountRef.current !== accountId) return;

        if (res.ok) {
          const data = (await res.json()) as {
            plan?: unknown;
            overrides?: unknown;
          };
          const plan = isAccountPlan(data.plan) ? data.plan : 'basic';
          setStored({
            accountId,
            entitlements: buildEntitlements(plan, data.overrides),
          });
          setLoading(false);
          return;
        }

        console.warn(
          `[EntitlementsProvider] HTTP ${res.status} (tentativa ${attempt + 1})`,
        );
      } catch (err) {
        console.warn(
          `[EntitlementsProvider] fetch failed (tentativa ${attempt + 1}):`,
          err,
        );
      }

      if (attempt < RETRY_DELAYS_MS.length) {
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_DELAYS_MS[attempt]),
        );
        if (requestedAccountRef.current !== accountId) return;
      }
    }

    // Esgotou as tentativas: mantém o fallback conservador (nada além do
    // core) até o próximo focus/reload, mas a sidebar não fica presa se a
    // próxima tentativa der certo.
    console.error(
      '[EntitlementsProvider] não foi possível carregar os entitlements; assumindo plano básico até a próxima atualização.',
    );
    setStored({ accountId, entitlements: DEFAULT_ENTITLEMENTS });
    setLoading(false);
  }, [accountId]);

  // Sem conta (deslogado) ou enquanto a conta mudou: nada além do core.
  const entitlements =
    stored && stored.accountId === accountId
      ? stored.entitlements
      : DEFAULT_ENTITLEMENTS;
  const effectiveLoading = accountId ? loading : false;

  useEffect(() => {
    if (profileLoading) return;
    // `load` é async e o primeiro setState só roda depois que o fetch
    // resolve — a regra marca falso positivo porque não enxerga através
    // do callback. Este efeito é o carregamento inicial, não um render
    // em cascata.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [profileLoading, load]);

  // Atualiza ao voltar para a aba — se o Super Admin alterou o plano,
  // o usuário vê a liberação sem precisar fazer logout.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible' && accountId) {
        void load();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [accountId, load]);

  const checkModule = useCallback(
    (key: ModuleKey) => Boolean(entitlements.modules[key]),
    [entitlements.modules]
  );

  const value = useMemo<EntitlementsContextValue>(
    () => ({
      plan: entitlements.plan,
      overrides: entitlements.overrides,
      modules: entitlements.modules,
      loading: effectiveLoading,
      hasModule: checkModule,
      refresh: load,
    }),
    [entitlements, effectiveLoading, checkModule, load]
  );

  return (
    <EntitlementsContext.Provider value={value}>
      {children}
    </EntitlementsContext.Provider>
  );
}

export function useEntitlements(): EntitlementsContextValue {
  const ctx = useContext(EntitlementsContext);
  if (!ctx) {
    return {
      plan: 'basic',
      overrides: {},
      modules: DEFAULT_ENTITLEMENTS.modules,
      loading: false,
      hasModule: () => false,
      refresh: async () => {},
    };
  }
  return ctx;
}
