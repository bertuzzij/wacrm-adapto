// ============================================================
// Recuperação de mensagens ausentes de uma conversa direto do WAHA.
//
// Quando o túnel oscila ou o servidor reinicia durante um deploy, uma
// mensagem que chegou no celular pode nunca ter batido no webhook.
//
// Este módulo:
//   1. Converte `contacts.phone` (individual ou `group:<jid>`) no `chatId`
//      que o WAHA entende.
//   2. Filtra apenas mensagens retornadas pelo WAHA cujo `stanzaMessageId`
//      ainda NÃO existe em `messages` para aquela conversa.
//   3. Ordena cronologicamente e re-injeta cada mensagem ausente pela ponte
//      `/api/whatsapp/waha-webhook` com `x-adapto-sync-reprocess: 1` e
//      `x-adapto-backfill: 1` (idempotente, sem disparar bots/IA/Push).
// ============================================================

import { stanzaMessageId } from '@/adapto/whatsapp-groups/message-key'
import { groupChatIdFromPhoneKey, isGroupPhoneKey } from '@/adapto/whatsapp-groups/identity'
import { astraBareMessageId } from '@/adapto/whatsapp-gateways/astracalls'
import { toChatId, type WahaChatMessage } from '@/lib/whatsapp/waha'

/** Resolve o `chatId` do WAHA a partir da chave salva em `contacts.phone`. */
export function resolveWahaChatIdForContact(phone: string | null | undefined): string | null {
  const raw = (phone ?? '').trim()
  if (!raw) return null
  if (isGroupPhoneKey(raw)) {
    return groupChatIdFromPhoneKey(raw)
  }
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 8) return null
  return toChatId(digits)
}

/**
 * Seleciona apenas as mensagens do WAHA que ainda não existem no CRM,
 * ordenadas da mais antiga para a mais recente para preservar a ordem na
 * conversa.
 */
export function selectMissingWahaMessages(
  wahaMessages: WahaChatMessage[],
  existingMessageIds: Set<string>,
): WahaChatMessage[] {
  const normalizedExisting = new Set<string>()
  for (const id of existingMessageIds) {
    if (!id) continue
    normalizedExisting.add(id)
    normalizedExisting.add(stanzaMessageId(id))
    normalizedExisting.add(astraBareMessageId(id))
  }

  const seenInBatch = new Set<string>()
  const missing: WahaChatMessage[] = []

  for (const msg of wahaMessages) {
    const rawId = typeof msg?.id === 'string' ? msg.id.trim() : ''
    if (!rawId) continue

    const canonicalId = stanzaMessageId(rawId)
    const bareId = astraBareMessageId(rawId)
    if (
      normalizedExisting.has(rawId) ||
      normalizedExisting.has(canonicalId) ||
      normalizedExisting.has(bareId)
    ) {
      continue
    }
    if (seenInBatch.has(canonicalId) || seenInBatch.has(bareId)) continue
    seenInBatch.add(canonicalId)
    seenInBatch.add(bareId)

    // Ignora entradas completamente vazias sem mídia/localização/texto.
    const hasContent =
      Boolean(msg.body?.trim()) ||
      Boolean(msg.hasMedia) ||
      (msg.location?.latitude != null && msg.location?.longitude != null)
    if (!hasContent) continue

    missing.push(msg)
  }

  return missing.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
}

/**
 * Monta o envelope de evento `message.any` aceito por `/api/whatsapp/waha-webhook`.
 * Para mensagens `fromMe` em chat individual, garante que `to` aponte para o
 * contato da conversa quando o endpoint de listagem do WAHA não preencher `to`.
 */
export function buildResyncWebhookEnvelope(args: {
  session: string
  myPhone: string
  chatId: string
  message: WahaChatMessage
}): Record<string, unknown> {
  const payload = { ...args.message }
  if (payload.fromMe && !args.chatId.endsWith('@g.us') && !payload.to) {
    payload.to = args.chatId
  }
  if (!payload.from) {
    payload.from = args.chatId
  }

  return {
    event: 'message.any',
    session: args.session,
    me: { id: toChatId(args.myPhone) },
    payload,
  }
}

export interface ResyncResult {
  checked: number
  recovered: number
  skipped: number
  failed: number
}

export async function runConversationResync(args: {
  wahaMessages: WahaChatMessage[]
  existingMessageIds: Set<string>
  session: string
  myPhone: string
  chatId: string
  ingest: (envelope: Record<string, unknown>) => Promise<boolean>
}): Promise<ResyncResult> {
  const missing = selectMissingWahaMessages(args.wahaMessages, args.existingMessageIds)
  let recovered = 0
  let failed = 0

  for (const message of missing) {
    const envelope = buildResyncWebhookEnvelope({
      session: args.session,
      myPhone: args.myPhone,
      chatId: args.chatId,
      message,
    })
    const ok = await args.ingest(envelope)
    if (ok) recovered += 1
    else failed += 1
  }

  return {
    checked: args.wahaMessages.length,
    recovered,
    skipped: Math.max(0, args.wahaMessages.length - missing.length),
    failed,
  }
}
