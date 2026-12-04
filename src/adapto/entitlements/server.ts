// ============================================================
// Entitlements (server-side) — leitura com cache TTL curto,
// guarda para APIs (`requireModule`) e helpers para webhooks/crons.
// ============================================================

import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  buildEntitlements,
  isAccountPlan,
  MODULE_META,
  type AccountEntitlements,
  type ModuleKey,
} from './modules';

const CACHE_TTL_MS = 30_000;

interface CacheEntry {
  entitlements: AccountEntitlements;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

export class ModuleDisabledError extends Error {
  readonly status = 403 as const;
  readonly code = 'MODULE_DISABLED' as const;
  readonly module: ModuleKey;

  constructor(module: ModuleKey) {
    super(
      `O módulo "${MODULE_META[module].label}" não está liberado no plano desta instituição.`
    );
    this.name = 'ModuleDisabledError';
    this.module = module;
  }
}

export function invalidateEntitlementsCache(accountId?: string): void {
  if (accountId) {
    cache.delete(accountId);
  } else {
    cache.clear();
  }
}

/**
 * Carrega os entitlements de uma conta via service_role com cache em
 * memória de 30s. Em produção, falha fechado para 'basic' caso não
 * exista linha ou ocorra erro transitório de banco.
 */
export async function getAccountEntitlements(
  accountId: string
): Promise<AccountEntitlements> {
  const now = Date.now();
  const hit = cache.get(accountId);
  if (hit && hit.expiresAt > now) {
    return hit.entitlements;
  }

  // Em testes unitários do upstream (Vitest) onde Supabase não está
  // configurado ou `supabaseAdmin` foi mockado sem `.from()`, devolve
  // `complete` para não quebrar suítes que não testam entitlements.
  if (process.env.VITEST) {
    const hasEnv =
      Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL) &&
      Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
    if (!hasEnv) {
      return buildEntitlements('complete');
    }
  }

  let admin: ReturnType<typeof supabaseAdmin>;
  try {
    admin = supabaseAdmin();
  } catch (err) {
    if (process.env.VITEST) return buildEntitlements('complete');
    console.error('[entitlements] supabaseAdmin init failed:', err);
    return buildEntitlements('basic');
  }

  if (!admin || typeof admin.from !== 'function') {
    if (process.env.VITEST) return buildEntitlements('complete');
    return buildEntitlements('basic');
  }

  const { data, error } = await admin
    .from('adapto_account_entitlements')
    .select('plan, module_overrides')
    .eq('account_id', accountId)
    .maybeSingle();

  if (error) {
    console.error(
      '[entitlements] failed to load for account',
      accountId,
      error.message
    );
    return buildEntitlements('basic');
  }

  const plan = isAccountPlan(data?.plan) ? data.plan : 'basic';
  const entitlements = buildEntitlements(plan, data?.module_overrides);

  cache.set(accountId, {
    entitlements,
    expiresAt: now + CACHE_TTL_MS,
  });

  return entitlements;
}

export async function accountHasModule(
  accountId: string,
  module: ModuleKey
): Promise<boolean> {
  const entitlements = await getAccountEntitlements(accountId);
  return entitlements.modules[module];
}

/**
 * Exige que a conta tenha o módulo ativo. Lança `ModuleDisabledError`
 * (HTTP 403, mapeado por `toErrorResponse`).
 */
export async function requireModule(
  accountId: string,
  module: ModuleKey
): Promise<void> {
  const allowed = await accountHasModule(accountId, module);
  if (!allowed) {
    throw new ModuleDisabledError(module);
  }
}
