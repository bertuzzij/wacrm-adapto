// ============================================================
// Lookup combinado contato + conversa em 1 única viagem ao Supabase.
//
// Antes, toda mensagem fazia:
//   1) SELECT * FROM contacts ...         (~150ms Brasil <-> US-East)
//   2) SELECT * FROM conversations ...    (~150ms Brasil <-> US-East)
//
// Com o embed do PostgREST (`select('*, conversations(*)')`), os dois
// chegam numa única resposta, economizando 1 RTT completo por mensagem sem
// nenhum risco de cache obsoleto (os dados vêm sempre frescos do Postgres).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { pickBestPhoneMatch } from '@/lib/contacts/dedupe'
import { normalizePhone, phoneVariants } from '@/lib/whatsapp/phone-utils'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRow = Record<string, any>

export interface ContactWithConversation {
  contact: AnyRow
  conversation: AnyRow | null
}

function pickCanonicalConversation(
  rawConversations: unknown,
  accountId: string,
): AnyRow | null {
  if (!Array.isArray(rawConversations) || rawConversations.length === 0) {
    return null
  }
  const matching = (rawConversations as AnyRow[]).filter(
    (c) => c && typeof c === 'object' && (!c.account_id || c.account_id === accountId),
  )
  if (matching.length === 0) return null
  if (matching.length === 1) return matching[0]

  // Mesma regra canônica de `findOrCreateConversation`: mais antiga primeiro.
  return [...matching].sort((a, b) =>
    String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')),
  )[0]
}

function splitContactAndConversation(
  row: AnyRow,
  accountId: string,
): ContactWithConversation {
  const { conversations, ...contactOnly } = row
  return {
    contact: contactOnly,
    conversation: pickCanonicalConversation(conversations, accountId),
  }
}

/**
 * Busca contato existente + conversa canônica numa única consulta PostgREST.
 * Retorna `null` se não encontrar contato (para o chamador seguir o fluxo de
 * criação) ou se a consulta falhar.
 */
export async function findExistingContactWithConversation(
  db: SupabaseClient,
  accountId: string,
  phone: string,
  isGroup: boolean,
): Promise<ContactWithConversation | null> {
  if (!phone) return null

  if (isGroup) {
    const { data, error } = await db
      .from('contacts')
      .select('*, conversations(*)')
      .eq('account_id', accountId)
      .eq('phone', phone)
      .order('created_at', { ascending: true })
      .limit(1)

    if (error || !data || data.length === 0) return null
    return splitContactAndConversation(data[0] as AnyRow, accountId)
  }

  const normalized = normalizePhone(phone)
  if (!normalized) return null

  const { data, error } = await db
    .from('contacts')
    .select('*, conversations(*)')
    .eq('account_id', accountId)
    .in('phone_normalized', phoneVariants(normalized))

  if (error || !data || data.length === 0) return null

  const matched = pickBestPhoneMatch(
    data as (AnyRow & { phone: string })[],
    phone,
  )
  if (!matched) return null

  return splitContactAndConversation(matched, accountId)
}
