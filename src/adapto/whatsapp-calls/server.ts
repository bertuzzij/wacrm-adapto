import { randomUUID } from 'node:crypto'
import {
  astraConfigured,
  astraFetch,
  astraPhone,
  astraRecipient,
  astraRequest,
  astraSessionPath,
  AstraCallsError,
} from '@/adapto/whatsapp-gateways/astracalls'
import { gatewayDb, getGatewayBinding } from '@/adapto/whatsapp-gateways/server'
import {
  canTransitionCallStatus,
  computeCallDurationSeconds,
  isUuid,
  normalizeCallPeerPhone,
} from './rules'
import type { CallDirection, CallMetadata, CallStatus, CallType, WhatsAppCallRecord } from './types'

export const CALL_RECORDINGS_BUCKET = 'call-recordings'
const MAX_RECORDING_BYTES = 50 * 1024 * 1024
const SAFE_CALL_ID_RE = /^[\w.-]{1,200}$/

/**
 * Confirma que o backend consegue ler as gravações do AstraCalls, antes de
 * ativar o toggle de gravação.
 *
 * Importante: no AstraCalls v1.1.8 a rota `GET /recordings/{callId}.mp3` é
 * pública por design — o `callId` atua como capability e o servidor não
 * aceita `X-API-Key` ali. Uma versão anterior exigia 401/403 nessa rota e,
 * por isso, o toggle de gravação nunca podia ser ativado.
 *
 * Aceitamos 401/403 (proxy protegendo) ou 404 (rota responde para um id
 * que nunca existiu). O CRM nunca serve o arquivo do AstraCalls ao
 * navegador: ele copia para o bucket privado `call-recordings` e entrega
 * por Signed URL, então a janela em que o MP3 fica sob a URL pública do
 * AstraCalls é limitada às 48h de retenção do próprio servidor.
 */
export async function requireProtectedRecordingSource(): Promise<void> {
  const url = process.env.ASTRACALLS_URL?.trim()
  if (!url) throw new AstraCallsError(503, 'AstraCalls indisponível.')
  const path = `/recordings/${randomUUID()}.mp3`
  try {
    const response = await fetch(new URL(path, url), {
      signal: AbortSignal.timeout(5_000), redirect: 'error', cache: 'no-store',
    })
    await response.body?.cancel()
    // Proxy protegendo a rota (401/403) ou rota pública respondendo "não
    // encontrado" para um id que nunca existiu: nos dois casos o backend
    // consegue copiar a gravação e nada real está exposto.
    if (response.status === 401 || response.status === 403 || response.status === 404) return
  } catch (err) {
    // Falha de rede/DNS: não dá para afirmar que a rota está protegida.
    console.warn('[whatsapp-calls] não foi possível sondar /recordings/ no AstraCalls:', err)
  }
  throw new AstraCallsError(
    503,
    'Não foi possível validar o acesso às gravações no AstraCalls. Verifique ASTRACALLS_URL e tente novamente.',
  )
}

export async function resolveAstraCallGateway(accountId: string): Promise<{ session: string }> {
  if (!astraConfigured()) {
    throw new AstraCallsError(503, 'AstraCalls indisponível nesta instalação.')
  }
  const binding = await getGatewayBinding('account_id', accountId)
  if (!binding || binding.active_gateway !== 'astracalls' || !binding.astra_session_id) {
    throw new AstraCallsError(409, 'Ative o gateway AstraCalls nesta conta para usar ligações.')
  }
  return { session: binding.astra_session_id }
}

export async function astraCallRequest<T>(
  method: string,
  path: string,
  options?: {
    clientId?: string
    body?: object
    timeoutMs?: number
  },
): Promise<T> {
  const headers = new Headers()
  if (options?.body) headers.set('Content-Type', 'application/json')
  if (options?.clientId) headers.set('X-Client-Id', options.clientId)
  const response = await astraFetch(path, {
    method,
    headers,
    body: options?.body ? JSON.stringify(options.body) : undefined,
    signal: options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
  })
  if (!response.ok) {
    let message = 'Falha ao operar chamada no AstraCalls.'
    try {
      const errJson = (await response.json()) as { error?: string }
      if (typeof errJson?.error === 'string' && errJson.error.trim()) {
        message = errJson.error.trim()
      }
    } catch {
      // mantém mensagem padrão
    }
    throw new AstraCallsError(response.status, message)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export function buildPhoneCandidates(rawPhone: string): string[] {
  const clean = normalizeCallPeerPhone(rawPhone, null)
  const set = new Set<string>()
  if (clean && clean !== 'unknown') {
    set.add(clean)
    set.add(`+${clean}`)
    // Variante do 9º dígito no Brasil (55 + DDD + 8 ou 9 dígitos)
    if (clean.startsWith('55') && clean.length === 13 && clean[4] === '9') {
      const without9 = `${clean.slice(0, 4)}${clean.slice(5)}`
      set.add(without9)
      set.add(`+${without9}`)
    } else if (clean.startsWith('55') && clean.length === 12) {
      const with9 = `${clean.slice(0, 4)}9${clean.slice(4)}`
      set.add(with9)
      set.add(`+${with9}`)
    }
  }
  return [...set]
}

export async function findContactAndConversationForCall(
  accountId: string,
  peerPhone: string,
): Promise<{ contactId: string | null; conversationId: string | null; contactName: string | null }> {
  const candidates = buildPhoneCandidates(peerPhone)
  if (candidates.length === 0) {
    return { contactId: null, conversationId: null, contactName: null }
  }
  const db = gatewayDb()
  const { data: contacts } = await db
    .from('contacts')
    .select('id, name, phone')
    .eq('account_id', accountId)
    .in('phone', candidates)
    .limit(5)

  const contact = Array.isArray(contacts) ? contacts[0] : null
  if (!contact?.id) {
    return { contactId: null, conversationId: null, contactName: null }
  }

  const { data: conv } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contact.id)
    .neq('kind', 'group')
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle()

  return {
    contactId: contact.id as string,
    conversationId: (conv?.id as string | undefined) ?? null,
    contactName: (contact.name as string | null) ?? null,
  }
}

export async function getCallForAccount(
  accountId: string,
  idOrAstraCallId: string,
): Promise<WhatsAppCallRecord | null> {
  const key = idOrAstraCallId.trim()
  if (!key) return null
  const db = gatewayDb()
  const query = db.from('adapto_whatsapp_calls').select('*').eq('account_id', accountId)
  const { data, error } = isUuid(key)
    ? await query.eq('id', key).maybeSingle()
    : await query.eq('astra_call_id', key).maybeSingle()
  if (error) throw error
  return (data as WhatsAppCallRecord | null) ?? null
}

export async function getCallByAstraKey(
  astraSessionId: string,
  astraCallId: string,
): Promise<WhatsAppCallRecord | null> {
  const { data, error } = await gatewayDb()
    .from('adapto_whatsapp_calls')
    .select('*')
    .eq('astra_session_id', astraSessionId)
    .eq('astra_call_id', astraCallId)
    .maybeSingle()
  if (error) throw error
  return (data as WhatsAppCallRecord | null) ?? null
}

export async function upsertCallState(input: {
  accountId: string
  astraSessionId: string
  astraCallId: string
  direction: CallDirection
  callType?: CallType
  peerPhone: string
  peerName?: string | null
  contactId?: string | null
  conversationId?: string | null
  status: CallStatus
  handledByUserId?: string | null
  startedAt?: string
  answeredAt?: string | null
  endedAt?: string | null
  endReason?: string | null
  metadataPatch?: CallMetadata
  snapshotStartedAt?: number
}, attempt = 0): Promise<WhatsAppCallRecord | null> {
  if (attempt >= 4) throw new Error('O estado da chamada mudou durante a atualização.')
  const db = gatewayDb()
  const existing = await getCallByAstraKey(input.astraSessionId, input.astraCallId)

  if (existing) {
    if (existing.account_id !== input.accountId) throw new Error('Vínculo da chamada inválido.')
    if (input.snapshotStartedAt !== undefined && Date.parse(existing.updated_at) >= input.snapshotStartedAt) return existing
    if (!canTransitionCallStatus(existing.status, input.status)) {
      // Mantém estado terminal, mas permite enriquecer metadados (ex.: endReason/metadata)
      if (!input.metadataPatch && !input.endReason) return existing
      const mergedMeta: CallMetadata = { ...(existing.metadata ?? {}), ...(input.metadataPatch ?? {}) }
      const { data: patched, error } = await db
        .from('adapto_whatsapp_calls')
        .update({
          end_reason: existing.end_reason ?? input.endReason ?? null,
          metadata: mergedMeta,
        })
        .eq('id', existing.id)
        .eq('updated_at', existing.updated_at)
        .select('*')
        .maybeSingle()
      if (error) throw error
      return patched ? patched as WhatsAppCallRecord : upsertCallState(input, attempt + 1)
    }

    const answeredAt = existing.answered_at ?? input.answeredAt ?? (input.status === 'active' ? new Date().toISOString() : null)
    const endedAt = existing.ended_at ?? input.endedAt ?? null
    const durationSeconds =
      existing.duration_seconds ?? computeCallDurationSeconds(answeredAt, endedAt)
    const mergedMeta: CallMetadata = { ...(existing.metadata ?? {}), ...(input.metadataPatch ?? {}) }

    const { data: updated, error } = await db
      .from('adapto_whatsapp_calls')
      .update({
        status: input.status,
        call_type: input.callType ?? existing.call_type,
        peer_name: input.peerName ?? existing.peer_name,
        contact_id: existing.contact_id ?? input.contactId ?? null,
        conversation_id: existing.conversation_id ?? input.conversationId ?? null,
        handled_by_user_id: input.handledByUserId !== undefined ? input.handledByUserId : existing.handled_by_user_id,
        answered_at: answeredAt,
        ended_at: endedAt,
        duration_seconds: durationSeconds,
        end_reason: input.endReason ?? existing.end_reason,
        metadata: mergedMeta,
      })
      .eq('id', existing.id)
      .eq('updated_at', existing.updated_at)
      .select('*')
      .maybeSingle()
    if (error) throw error
    return updated ? updated as WhatsAppCallRecord : upsertCallState(input, attempt + 1)
  }

  let contactId = input.contactId ?? null
  let conversationId = input.conversationId ?? null
  let peerName = input.peerName ?? null
  if (!contactId || !conversationId) {
    const linked = await findContactAndConversationForCall(input.accountId, input.peerPhone)
    contactId = contactId ?? linked.contactId
    conversationId = conversationId ?? linked.conversationId
    peerName = peerName ?? linked.contactName
  }

  const answeredAt = input.answeredAt ?? (input.status === 'active' ? new Date().toISOString() : null)
  const endedAt = input.endedAt ?? null
  const durationSeconds = computeCallDurationSeconds(answeredAt, endedAt)

  const { data: inserted, error } = await db
    .from('adapto_whatsapp_calls')
    .upsert(
      {
        account_id: input.accountId,
        astra_session_id: input.astraSessionId,
        astra_call_id: input.astraCallId,
        direction: input.direction,
        call_type: input.callType ?? 'voice',
        peer_phone: normalizeCallPeerPhone(input.peerPhone, null),
        peer_name: peerName,
        contact_id: contactId,
        conversation_id: conversationId,
        status: input.status,
        handled_by_user_id: input.handledByUserId ?? null,
        started_at: input.startedAt ?? new Date().toISOString(),
        answered_at: answeredAt,
        ended_at: endedAt,
        duration_seconds: durationSeconds,
        end_reason: input.endReason ?? null,
        metadata: input.metadataPatch ?? {},
      },
      { onConflict: 'astra_session_id,astra_call_id', ignoreDuplicates: true },
    )
    .select('*')
    .maybeSingle()
  if (error) throw error
  return inserted ? inserted as WhatsAppCallRecord : upsertCallState(input, attempt + 1)
}

/**
 * Baixa a gravação MP3 gerada pelo AstraCalls (que expira em 48h na instância)
 * e persiste permanentemente no bucket privado `call-recordings` do Supabase Storage.
 */
export async function syncCallRecordingFromWebhook(
  accountId: string,
  astraSessionId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const callId = typeof data.callId === 'string' ? data.callId.trim() : ''
  if (!callId || !SAFE_CALL_ID_RE.test(callId) || callId.includes('..')) return

  const secondsRaw = Number(data.seconds)
  const seconds = Number.isFinite(secondsRaw) && secondsRaw >= 0 ? Math.round(secondsRaw) : null
  const existing = await getCallByAstraKey(astraSessionId, callId)
  if (!existing || existing.account_id !== accountId) {
    throw new Error('A chamada da gravação ainda não está no histórico desta conta.')
  }
  if (existing.recording_storage_path) return

  // Baixa sempre direto da URL configurada do AstraCalls (evita SSRF via campo `url` arbitrário)
  const response = await astraFetch(`/recordings/${encodeURIComponent(callId)}.mp3`, {
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    console.warn('[whatsapp-calls] falha ao baixar gravação do AstraCalls:', {
      accountId,
      callId,
      status: response.status,
    })
    throw new Error('A gravação ainda não está disponível no AstraCalls.')
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_RECORDING_BYTES) {
    console.warn('[whatsapp-calls] gravação excede limite de 50 MB, ignorada:', {
      accountId,
      callId,
      contentLength,
    })
    await response.body?.cancel()
    return
  }

  const reader = response.body?.getReader()
  if (!reader) throw new Error('A gravação retornou sem conteúdo.')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RECORDING_BYTES) {
        await reader.cancel()
        return
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!size) throw new Error('A gravação retornou sem conteúdo.')
  const buffer = Buffer.concat(chunks, size)
  const mimeType = 'audio/mpeg'
  const storagePath = `account-${accountId}/${existing.id}.mp3`
  const db = gatewayDb()

  const { error: uploadError } = await db.storage
    .from(CALL_RECORDINGS_BUCKET)
    .upload(storagePath, buffer, {
      contentType: mimeType,
      upsert: true,
    })

  if (uploadError) {
    throw uploadError
  }

  const { error } = await db.from('adapto_whatsapp_calls')
    .update({
      recording_storage_path: storagePath,
      recording_mime_type: mimeType,
      recording_duration_seconds: seconds ?? existing.duration_seconds,
    })
    .eq('id', existing.id).eq('account_id', accountId)
  if (error) throw error
}

export async function getAstraRecordingEnabled(session: string): Promise<boolean> {
  try {
    const res = await astraRequest<{ enabled?: boolean }>('GET', `${astraSessionPath(session)}/recording`)
    return Boolean(res?.enabled)
  } catch {
    return false
  }
}

export async function setAstraRecordingEnabled(session: string, enabled: boolean): Promise<boolean> {
  const res = await astraRequest<{ enabled?: boolean }>(
    'PUT',
    `${astraSessionPath(session)}/recording`,
    { enabled },
  )
  return typeof res?.enabled === 'boolean' ? res.enabled : enabled
}

export function formatDialPhone(raw: string): string | null {
  const digits = astraPhone(raw.trim().replace(/^\+/, ''))
  if (digits) return digits
  const stripped = raw.replace(/\D/g, '')
  if (stripped.length >= 8 && stripped.length <= 15) return stripped
  return null
}

export { astraRecipient, astraSessionPath }
