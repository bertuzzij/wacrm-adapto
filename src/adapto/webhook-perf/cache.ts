// ============================================================
// Cache TTL em memória para `whatsapp_config` por `phone_number_id`.
//
// Antes, cada mensagem recebida consultava `whatsapp_config` até 3 vezes
// em sequência (waha-webhook -> openPromptFor -> webhook/route.ts), pagando
// ~150ms por RTT Brasil <-> Supabase (us-east-1) em cada chamada.
//
// A configuração raramente muda; 60s de TTL + invalidação explícita ao
// salvar em `/api/whatsapp/config` zera essas idas extras sem risco.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

const DEFAULT_TTL_MS = 60_000
const MAX_ENTRIES = 100

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CachedWhatsappConfigRow = Record<string, any> & {
  account_id: string
  user_id: string
  access_token: string
  phone_number_id?: string
  mirror_inbound_media?: boolean | null
}

interface CacheEntry {
  rows: CachedWhatsappConfigRow[]
  expiresAt: number
}

const configCache = new Map<string, CacheEntry>()

/**
 * Busca `whatsapp_config` por `phone_number_id` com cache TTL em memória.
 * Só cacheia respostas válidas com exatamente 1 linha (a situação normal);
 * erros ou configurações ausentes nunca ficam presos em cache.
 */
export async function getCachedWhatsappConfigRows(
  db: SupabaseClient,
  phoneNumberId: string,
  opts: { ttlMs?: number; now?: () => number } = {},
): Promise<{ data: CachedWhatsappConfigRow[] | null; error: unknown }> {
  const key = phoneNumberId.trim()
  if (!key) return { data: [], error: null }

  const nowMs = (opts.now ?? Date.now)()
  const cached = configCache.get(key)
  if (cached && cached.expiresAt > nowMs) {
    return { data: cached.rows, error: null }
  }

  const { data, error } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('phone_number_id', key)

  if (error) {
    return { data: null, error }
  }

  const rows = (data ?? []) as CachedWhatsappConfigRow[]
  if (rows.length === 1) {
    if (configCache.size >= MAX_ENTRIES) {
      const oldest = configCache.keys().next().value
      if (oldest !== undefined) configCache.delete(oldest)
    }
    configCache.set(key, {
      rows,
      expiresAt: nowMs + (opts.ttlMs ?? DEFAULT_TTL_MS),
    })
  }

  return { data: rows, error: null }
}

/**
 * Resolve apenas o `account_id` aquecendo o mesmo cache usado pelo
 * `webhook/route.ts` logo em seguida (0ms na segunda leitura).
 */
export async function getCachedAccountIdByPhone(
  db: SupabaseClient,
  phoneNumberId: string,
  opts: { ttlMs?: number; now?: () => number } = {},
): Promise<string | null> {
  try {
    const { data, error } = await getCachedWhatsappConfigRows(db, phoneNumberId, opts)
    if (error || !data || data.length !== 1) return null
    return data[0].account_id ?? null
  } catch {
    return null
  }
}

/** Invalida o cache (chamado ao salvar em `/api/whatsapp/config` e em testes). */
export function invalidateWhatsappConfigCache(phoneNumberId?: string): void {
  if (phoneNumberId) {
    configCache.delete(phoneNumberId.trim())
  } else {
    configCache.clear()
  }
}
