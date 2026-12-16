import { createHmac } from 'node:crypto'
import { POST as processWhatsAppWebhook } from '@/app/api/whatsapp/webhook/route'
import { groupDisplayName, groupPhoneKey, isGroupChatId } from '@/adapto/whatsapp-groups/identity'
import { stanzaMessageId } from '@/adapto/whatsapp-groups/message-key'
import { findExistingContact } from '@/lib/contacts/dedupe'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'
import { matchOption, optionsOf, type ReplyOption } from '@/lib/whatsapp/waha-reply'
import { matchOpenPromptFast } from '@/adapto/webhook-perf/open-prompt'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'
import { astraBareMessageId, astraMediaId, astraPhone, fetchAstraGroupName } from './astracalls'
import { syncCallRecordingFromWebhook } from '@/adapto/whatsapp-calls/server'
import { describeUnsupportedType, isProtocolNoise } from './message-classify'
import { gatewayDb, type GatewayBinding } from './server'
import { normalizeLid } from '@/adapto/waha-lid/extract'

export interface AstraEvent {
  type: string
  timestamp: string
  data: Record<string, unknown> & { session: string }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function parseAstraEvent(raw: string): AstraEvent | null {
  try {
    const body = object(JSON.parse(raw))
    const data = object(body.data)
    if (typeof body.type !== 'string' || typeof body.timestamp !== 'string'
      || typeof data.session !== 'string' || !/^[\w-]{1,128}$/.test(data.session)) return null
    return { type: body.type, timestamp: body.timestamp, data: { ...data, session: data.session } }
  } catch {
    return null
  }
}

function timestamp(event: AstraEvent): string {
  const value = event.data.timestamp
  const ms = typeof value === 'number' ? value : Date.parse(event.timestamp)
  if (!Number.isFinite(ms) || ms < 0 || ms > 8.64e15) throw new Error('Timestamp de evento inválido.')
  return String(Math.floor(ms / 1000))
}

async function conversationPhone(accountId: string, chat: string, phone: unknown): Promise<string | null> {
  if (isGroupChatId(chat)) return groupPhoneKey(chat)
  const lid = normalizeLid(chat)
  const identified = astraPhone(string(phone)) ?? astraPhone(chat)
  if (identified) {
    if (lid) {
      const { error } = await gatewayDb().from('waha_lid_map')
        .upsert({ account_id: accountId, lid, phone: identified }, { onConflict: 'account_id,lid' })
      if (error) throw error
    }
    return identified
  }
  if (lid) {
    const { data, error } = await gatewayDb().from('waha_lid_map').select('phone')
      .eq('account_id', accountId).eq('lid', lid).maybeSingle()
    if (error) throw error
    if (data?.phone) return data.phone
  }
  return null
}

function unwrapRawMessage(raw: Record<string, unknown>): Record<string, unknown> {
  let current = raw
  for (let i = 0; i < 6; i++) {
    const wrapped = [
      object(object(current.ephemeralMessage).message),
      object(object(current.viewOnceMessageV2).message),
      object(object(current.viewOnceMessageV2Extension).message),
      object(object(current.viewOnceMessage).message),
      object(object(current.documentWithCaptionMessage).message),
      object(object(current.botForwardedMessage).message),
    ].find((candidate) => Object.keys(candidate).length > 0)
    if (!wrapped) break
    current = wrapped
  }
  return current
}

function receivedContent(event: AstraEvent, id: string): Record<string, unknown> {
  const data = event.data
  const raw = unwrapRawMessage(object(data.raw))
  const native = object(raw.interactiveResponseMessage)
  const flow = object(native.nativeFlowResponseMessage)
  const list = object(object(raw.listResponseMessage).singleSelectReply)
  let flowParams: Record<string, unknown> = {}
  const flowParamsRaw = string(flow.paramsJSON) ?? string(flow.paramsJson)
  try {
    if (flowParamsRaw) flowParams = object(JSON.parse(flowParamsRaw))
  } catch { /* non-standard response body */ }
  const pickedId = string(flowParams.id)
    ?? string(list.selectedRowID)
    ?? string(list.selectedRowId)
    ?? string(object(raw.buttonsResponseMessage).selectedButtonID)
    ?? string(object(raw.buttonsResponseMessage).selectedButtonId)
    ?? string(object(raw.templateButtonReplyMessage).selectedID)
    ?? string(object(raw.templateButtonReplyMessage).selectedId)
  if (pickedId) return {
    type: 'interactive',
    interactive: { type: 'button_reply', button_reply: { id: pickedId, title: string(data.text) ?? pickedId } },
  }
  const type = string(data.type) ?? 'text'
  const text = string(data.text)?.trim()
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(type) && /^[\w-]{1,200}$/.test(id)) {
    const media = object(raw[`${type}Message`])
    const defaultMime: Record<string, string> = {
      image: 'image/jpeg', video: 'video/mp4', audio: 'audio/ogg',
      document: 'application/octet-stream', sticker: 'image/webp',
    }
    const entry: Record<string, unknown> = {
      id: astraMediaId(data.session, id),
      mime_type: string(media.mimetype) ?? defaultMime[type],
    }
    if (type !== 'audio' && type !== 'sticker' && text) entry.caption = text
    const fileName = string(media.fileName)
    if (type === 'document' && fileName) entry.filename = fileName
    return { type, [type]: entry }
  }
  const location = object(raw.locationMessage)
  if (type === 'location' && typeof location.degreesLatitude === 'number' && typeof location.degreesLongitude === 'number') {
    return { type, location: { latitude: location.degreesLatitude, longitude: location.degreesLongitude, name: location.name, address: location.address } }
  }
  // Tipos que o WhatsApp entrega e o CRM ainda não renderiza com anexo
  // (contato, enquete) chegam aqui sem texto. O rótulo é legível em vez do
  // cru `[WhatsApp: unknown]` que aparecia na conversa.
  return { type: 'text', text: { body: text || describeUnsupportedType(type) } }
}

async function openPromptForAstra(accountId: string, phone: string): Promise<ReplyOption[] | null> {
  const db = gatewayDb()
  const contact = await findExistingContact(db, accountId, phone)
  if (!contact) return null
  const { data: conv } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contact.id)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!conv) return null
  const { data: last } = await db
    .from('messages')
    .select('content_type, sender_type, interactive_payload')
    .eq('conversation_id', conv.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const row = last as {
    content_type: string | null
    sender_type: string | null
    interactive_payload: InteractiveMessagePayload | null
  } | null
  if (!row || row.sender_type === 'customer' || row.content_type !== 'interactive' || !row.interactive_payload) {
    return null
  }
  return optionsOf(row.interactive_payload)
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

async function findScopedMessage(accountId: string, id: string) {
  const db = gatewayDb()
  const bare = astraBareMessageId(id)
  const { data: rows, error } = await db.from('messages')
    .select('id, message_id, conversation_id, content_type, interactive_payload, conversations!inner(account_id)')
    .eq('message_id', id).eq('conversations.account_id', accountId).limit(2)
  if (error) throw error
  if (rows && rows.length > 0) return rows
  if (/^[\w-]{6,200}$/.test(bare)) {
    const escaped = escapeLike(bare)
    const { data: legacyRows, error: legacyError } = await db.from('messages')
      .select('id, message_id, conversation_id, content_type, interactive_payload, conversations!inner(account_id)')
      .or(`message_id.like.%\\_${escaped},message_id.like.%\\_${escaped}\\_%`)
      .eq('conversations.account_id', accountId).limit(5)
    if (legacyError) throw legacyError
    return (legacyRows ?? []).filter(
      (row) => typeof row.message_id === 'string' && astraBareMessageId(row.message_id) === bare,
    )
  }
  return []
}

async function resolveStoredMessageId(accountId: string, rawId: string): Promise<string> {
  const canonical = stanzaMessageId(rawId)
  try {
    const matches = await findScopedMessage(accountId, canonical)
    if (matches.length === 1 && typeof matches[0].message_id === 'string') {
      return matches[0].message_id
    }
  } catch {
    // fallback para o ID canônico quando a busca opcional falhar
  }
  return canonical
}

async function updateOriginalMessage(accountId: string, id: string, event: AstraEvent) {
  const db = gatewayDb()
  const rows = await findScopedMessage(accountId, id)
  if (rows.length !== 1) {
    // Se a mensagem ainda não chegou (chegada fora de ordem < 60s), devolve erro retentável (503).
    // Para mensagens anteriores ao CRM ou ambíguas, registra aviso e responde 200 para não saturar a DLQ.
    const eventMs = typeof event.data.timestamp === 'number' ? event.data.timestamp : Date.parse(event.timestamp)
    if (rows.length === 0 && Number.isFinite(eventMs) && Math.abs(Date.now() - eventMs) < 60_000) {
      throw new Error('Mensagem original indisponível para atualização.')
    }
    console.warn('[astracalls-webhook] atualização ignorada (alvo não encontrado ou ambíguo):', {
      accountId,
      id,
      matches: rows.length,
      type: event.type,
    })
    return
  }
  const target = rows[0]
  if (target.content_type === 'deleted') return
  const deleted = event.type === 'deleted'
  const at = new Date(Number(timestamp(event)) * 1000).toISOString()
  const update = deleted
    ? { content_type: 'deleted', content_text: null, deleted_at: at }
    : { content_text: string(event.data.text) ?? '', edited_at: at }
  let query = db.from('messages').update(update).eq('id', target.id)
  if (!deleted) query = query.neq('content_type', 'deleted').or(`edited_at.is.null,edited_at.lt.${at}`)
  const { data: updated, error: updateError } = await query.select('id')
  if (updateError) throw updateError
  if (!updated?.length) return
  const { data: latest, error: latestError } = await db.from('messages').select('id')
    .eq('conversation_id', target.conversation_id).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (latestError) throw latestError
  if (latest?.id === target.id) {
    const { error: previewError } = await db.from('conversations').update({ last_message_text: deleted ? '[Mensagem apagada]' : update.content_text })
      .eq('id', target.conversation_id).eq('account_id', accountId)
    if (previewError) throw previewError
  }
}

const OPERATIONAL_EVENTS = new Set([
  'session_status',
  'session_warning',
  'session_health',
  'restriction',
  'message_capping',
  'message_unavailable',
])

export async function processAstraEvent(event: AstraEvent, binding: GatewayBinding, deliveryId: string, backfill = false) {
  const { type, data } = event
  if (OPERATIONAL_EVENTS.has(type)) {
    console.warn('[astracalls-webhook] evento operacional recebido:', {
      accountId: binding.account_id,
      session: data.session,
      type,
      code: data.code ?? data.status ?? data.state ?? null,
    })
    return
  }
  if (type === 'recording') {
    if (binding.astra_session_id) {
      await syncCallRecordingFromWebhook(binding.account_id, binding.astra_session_id, data)
    }
    return
  }
  if (!['message', 'receipt', 'reaction', 'deleted', 'poll_vote'].includes(type)) return
  const chat = string(data.chat)
  if (!chat || chat.startsWith('status@') || chat.endsWith('@newsletter')) return

  const accountId = binding.account_id
  const { data: config, error } = await gatewayDb().from('whatsapp_config').select('phone_number_id')
    .eq('account_id', accountId).maybeSingle()
  if (error || !config) throw new Error('Configuração de WhatsApp indisponível para a conta.')
  const ownPhone = config.phone_number_id
  const id = string(data.id)
  if (type === 'deleted' || (type === 'message' && data.edited === true)) {
    const original = type === 'deleted' ? id : string(data.editedId)
    if (original) await updateOriginalMessage(accountId, stanzaMessageId(original), event)
    return
  }

  let value: Record<string, unknown>
  if (type === 'receipt') {
    const kind = data.type
    const status = kind === 'read' || kind === 'played' ? 'read' : kind === '' || kind === 'delivered' ? 'delivered' : null
    if (!status || !Array.isArray(data.ids)) return
    const rawIds = data.ids.filter((item): item is string => typeof item === 'string')
    const resolvedIds = await Promise.all(rawIds.map((item) => resolveStoredMessageId(accountId, item)))
    value = { statuses: resolvedIds.map((resolvedId) => ({
      id: resolvedId, status, timestamp: timestamp(event), recipient_id: chat,
    })) }
  } else {
    const actor = string(data.sender) ?? string(data.reactor) ?? string(data.voter)
    const actorPhone = astraPhone(string(data.senderPhone) ?? string(data.reactorPhone) ?? string(data.voterPhone))
      ?? astraPhone(actor)
    if ((type === 'reaction' || type === 'poll_vote') && (data.fromMe === true || actorPhone === ownPhone)) return
    const phone = await conversationPhone(accountId, chat, data.chatPhone ?? (data.fromMe ? undefined : actorPhone))
    if (!phone) {
      if (type === 'reaction') return
      throw new Error('Evento sem vínculo com um telefone do WhatsApp.')
    }
    const group = isGroupChatId(chat)
    const name = string(data.pushName) ?? string(data.reactorName)
    let profile: Record<string, string> = !group && !data.fromMe && name ? { name } : {}
    if (group) {
      const groupName = groupDisplayName(await fetchAstraGroupName(data.session, chat))
      if (groupName) profile = { name: groupName }
    }
    let content: Record<string, unknown>
    if (type === 'reaction') {
      if (typeof data.messageId !== 'string') return
      const targetId = await resolveStoredMessageId(accountId, data.messageId)
      content = { type: 'reaction', reaction: { message_id: targetId, emoji: string(data.emoji) ?? '' } }
    } else if (type === 'poll_vote') {
      if (typeof data.pollMessageId !== 'string' || !Array.isArray(data.selectedNames) || typeof data.selectedNames[0] !== 'string') return
      const prompts = await findScopedMessage(accountId, stanzaMessageId(data.pollMessageId))
      const options = prompts.length === 1 && prompts[0].interactive_payload
        ? optionsOf(prompts[0].interactive_payload as InteractiveMessagePayload)
        : null
      const picked = options ? matchOption(options, data.selectedNames[0]) : null
      if (!picked) return
      content = { type: 'interactive', interactive: { type: 'button_reply', button_reply: picked } }
    } else {
      if (!id) return
      // Mensagens de protocolo do WhatsApp (sincronização de histórico,
      // distribuição de chave de grupo, estado da conversa) chegam com
      // `type: "unknown"` e não têm conteúdo exibível. Sem este descarte
      // elas viram uma bolha "[WhatsApp: unknown]" numa conversa que nunca
      // recebeu nada de fato.
      //
      // Só decidimos quando o payload cru veio de fato: eventos sem `raw`
      // (texto plano já normalizado pelo gateway) têm `type` próprio e não
      // podem ser julgados por ausência de chaves.
      const rawPayload = object(data.raw)
      if (Object.keys(rawPayload).length > 0 && isProtocolNoise(unwrapRawMessage(rawPayload))) return
      content = receivedContent(event, id)
      if (!group && data.fromMe !== true && content.type === 'text') {
        const bodyText = string(object(content.text).body)
        if (bodyText) {
          const matched = await matchOpenPromptFast({
            db: gatewayDb(),
            accountId,
            phone,
            text: bodyText,
            fallbackLookup: () => openPromptForAstra(accountId, phone),
          })
          if (matched) {
            content = { type: 'interactive', interactive: { type: 'button_reply', button_reply: matched } }
          }
        }
      }
    }
    const quote = string(data.quotedMessageId)
    const resolvedQuote = quote ? await resolveStoredMessageId(accountId, quote) : undefined
    value = {
      contacts: [{ wa_id: phone, profile }],
      messages: [{
        ...content, id: stanzaMessageId(id ?? deliveryId), from: phone, timestamp: timestamp(event),
        ...(data.fromMe === true ? { crm_sender: 'agent' } : {}),
        ...(group && data.fromMe !== true ? { author_name: name, author_wa_id: actor, author_phone: actorPhone } : {}),
        ...(resolvedQuote ? { context: { id: resolvedQuote } } : {}),
      }],
    }
  }

  const secret = parseAppSecrets(process.env.META_APP_SECRET)[0]
  if (!secret) throw new Error('O segredo do processador de WhatsApp está ausente.')
  const raw = JSON.stringify({ entry: [{ id: 'astracalls', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: ownPhone, phone_number_id: ownPhone },
    ...value,
  } }] }] })
  const response = await processWhatsAppWebhook(new Request('http://localhost/api/whatsapp/webhook', {
    method: 'POST', body: raw, headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
      'x-adapto-sync-reprocess': '1',
      // Permite ao webhook enriquecer nome/foto do contato no AstraCalls,
      // o mesmo que o WAHA já fazia pelo enrichContact.
      ...(typeof data.session === 'string' ? { 'x-adapto-astra-session': data.session } : {}),
      ...(backfill ? { 'x-adapto-backfill': '1' } : {}),
    },
  }))
  if (!response.ok) throw new Error('O CRM não confirmou o processamento do webhook.')
}
