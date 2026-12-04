'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  const [entitlements, setEntitlements] =
    useState<AccountEntitlements>(DEFAULT_ENTITLEMENTS);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!accountId) {
      if (!profileLoading) {
        setEntitlements(DEFAULT_ENTITLEMENTS);
        setLoading(false);
      }
      return;
    }

    try {
      const res = await fetch('/api/adapto/entitlements', {
        cache: 'no-store',
      });
      if (!res.ok) {
        setEntitlements(DEFAULT_ENTITLEMENTS);
        return;
      }
      const data = (await res.json()) as {
        plan?: unknown;
        overrides?: unknown;
      };
      const plan = isAccountPlan(data.plan) ? data.plan : 'basic';
      setEntitlements(buildEntitlements(plan, data.overrides));
    } catch (err) {
      console.error('[EntitlementsProvider] fetch failed:', err);
      setEntitlements(DEFAULT_ENTITLEMENTS);
    } finally {
      setLoading(false);
    }
  }, [accountId, profileLoading]);

  useEffect(() => {
    if (profileLoading) return;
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
      loading,
      hasModule: checkModule,
      refresh: load,
    }),
    [entitlements, loading, checkModule, load]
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
