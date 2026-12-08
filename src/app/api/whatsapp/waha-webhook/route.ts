import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { POST as metaWebhookPost } from '../webhook/route'
import { findExistingContact } from '@/lib/contacts/dedupe'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'
import {
  matchOption,
  nativeReply,
  optionsOf,
  type ReplyOption,
} from '@/lib/whatsapp/waha-reply'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import {
  chatIdToPhone,
  encodeWahaMediaId,
  isWahaMode,
} from '@/lib/whatsapp/waha'
import {
  groupDisplayName,
  groupPhoneKey,
  isGroupChatId,
} from '@/adapto/whatsapp-groups/identity'
import { fetchGroupName } from '@/adapto/whatsapp-groups/server'
import { contactIdForFromMe } from '@/adapto/whatsapp-groups/from-me'
import { messageAuthorFrom } from '@/adapto/whatsapp-groups/author'
import { stanzaMessageId } from '@/adapto/whatsapp-groups/message-key'
import { handleWahaCallReceived } from '@/adapto/call-auto-reject/server'
import { parseWahaEditEvent } from '@/adapto/inbox/edit-message'
import {
  resolveWahaPhone,
  type LidResolutionFailure,
} from '@/adapto/waha-lid/resolver'
import {
  buildMessagePreview,
  recordSystemError,
  type SystemErrorCategory,
} from '@/adapto/system-errors/server'
import {
  buildWahaDedupKey,
  claimWahaMessageDedup,
  releaseWahaMessageDedup,
} from '@/adapto/webhook-perf/dedup'
import { getCachedAccountIdByPhone, getCachedWhatsappConfigRows } from '@/adapto/webhook-perf/cache'
import { matchOpenPromptFast } from '@/adapto/webhook-perf/open-prompt'
import { getWhatsAppGateway } from '@/adapto/whatsapp-gateways/server'

/**
 * WAHA → CRM bridge.
 *
 * Point WAHA's session webhook at:
 *   {APP_URL}/api/whatsapp/waha-webhook?token={WAHA_WEBHOOK_SECRET}
 * with events `message`, `message.any`, `message.ack`, `message.reaction`, `message.edited`, `poll.vote` and `call.received`.
 *
 * Answers to buttons / lists / polls / numbered text menus are converted
 * to an `interactive` button_reply carrying the original button id, so
 * Flows and automations advance exactly as with the official API.
 *
 * Each event is translated to the Meta Cloud API webhook shape and handed
 * to the existing Meta webhook handler (signed with META_APP_SECRET), so
 * contacts, conversations, automations, flows and AI replies all run
 * through the same code path as the official API.
 */

export const maxDuration = 60

interface WahaMedia {
  url?: string | null
  mimetype?: string | null
  filename?: string | null
}

interface WahaPayload {
  id?: string
  editedMessageId?: string
  timestamp?: number
  from?: string
  to?: string
  fromMe?: boolean
  isGroup?: boolean
  isVideo?: boolean
  body?: string
  hasMedia?: boolean
  media?: WahaMedia | null
  replyTo?: { id?: string } | null
  location?: { latitude?: number; longitude?: number; name?: string; address?: string } | null
  ack?: number
  ackName?: string
  reaction?: { text?: string; messageId?: string }
  /** `poll.vote` events. */
  vote?: {
    id?: string
    from?: string
    fromMe?: boolean
    selectedOptions?: string[]
    timestamp?: number
  }
  poll?: { id?: string; fromMe?: boolean }
  _data?: {
    type?: string
    notifyName?: string
    pushName?: string
    key?: {
      remoteJid?: string
      remoteJidAlt?: string
      participant?: string
      participantAlt?: string
    }
    Info?: {
      Chat?: string
      Sender?: string
      SenderAlt?: string
      RecipientAlt?: string
      PushName?: string
      IsGroup?: boolean
    }
    [k: string]: unknown
  }
}

interface WahaEvent {
  event?: string
  session?: string
  me?: { id?: string; pushName?: string }
  payload?: WahaPayload
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
  }
  return _adminClient
}

interface PromptRow {
  content_type: string | null
  sender_type: string | null
  interactive_payload: InteractiveMessagePayload | null
}

/** The interactive prompt we sent as WhatsApp message `messageId` (poll or text menu). */
async function promptByMessageId(messageId: string): Promise<ReplyOption[] | null> {
  const { data } = await supabaseAdmin()
    .from('messages')
    .select('content_type, sender_type, interactive_payload')
    .eq('message_id', messageId)
    .limit(1)
    .maybeSingle()
  const row = data as PromptRow | null
  if (row?.content_type !== 'interactive' || !row.interactive_payload) return null
  return optionsOf(row.interactive_payload)
}

/**
 * Options of the interactive prompt this contact is currently answering:
 * only when the latest message of the conversation is our prompt, so a
 * stray "1" in an ordinary chat is never hijacked.
 */
async function openPromptFor(accountId: string, phone: string): Promise<ReplyOption[] | null> {
  const db = supabaseAdmin()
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
  const row = last as PromptRow | null
  if (
    !row ||
    row.sender_type === 'customer' ||
    row.content_type !== 'interactive' ||
    !row.interactive_payload
  ) {
    return null
  }
  return optionsOf(row.interactive_payload)
}

function tokenOk(request: Request): boolean {
  const expected = process.env.WAHA_WEBHOOK_SECRET?.trim()
  if (!expected) return false
  const url = new URL(request.url)
  const presented =
    url.searchParams.get('token') ?? request.headers.get('x-webhook-token') ?? ''
  const a = crypto.createHash('sha256').update(expected).digest()
  const b = crypto.createHash('sha256').update(presented).digest()
  return crypto.timingSafeEqual(a, b)
}

/**
 * Chats que o CRM não trata como conversa.
 *
 * `@g.us` (grupo) deixou de estar nesta lista: grupos agora viram
 * conversa na inbox, em modo somente leitura. Ver
 * `src/adapto/whatsapp-groups/identity.ts` para como o id de grupo é
 * acomodado num schema que exige `contacts.phone`.
 *
 * `status@` e `@newsletter` continuam fora: não são conversa com
 * ninguém, e não há para onde atribuí-los.
 */
function isIgnoredChat(chatId: string | undefined): boolean {
  if (!chatId) return true
  return chatId.startsWith('status@') || chatId.endsWith('@newsletter')
}

async function resolveAccountIdByPhone(myPhone: string): Promise<string | null> {
  if (!myPhone) return null
  return getCachedAccountIdByPhone(supabaseAdmin(), myPhone)
}

/** Real phone digits for a chat id, resolving `@lid` identifiers in layers. */
async function phoneFor(
  chatId: string,
  payload: WahaPayload,
  opts: {
    direction: 'inbound' | 'outbound'
    accountId: string | null
    myPhone: string
  },
) {
  return resolveWahaPhone({
    db: supabaseAdmin(),
    accountId: opts.accountId,
    chatId,
    payload,
    direction: opts.direction,
    myPhone: opts.myPhone,
  })
}

function errorCategoryFor(code: string): SystemErrorCategory {
  if (code === 'waha_timeout' || code === 'waha_unreachable') {
    return 'waha_unreachable'
  }
  return 'lid_resolution'
}

function mediaType(media: WahaMedia, wahaType?: string): 'image' | 'video' | 'audio' | 'document' | 'sticker' {
  const mime = (media.mimetype ?? '').toLowerCase()
  if (wahaType === 'sticker') return 'sticker'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'document'
}

function buildMetaMessage(
  payload: WahaPayload,
  phone: string,
): Record<string, unknown> | null {
  const base = {
    from: phone,
    // Chave sem o segmento de participante: o `payload.id` de grupo carrega
    // um quarto segmento (telefone ou LID de quem enviou) que muda entre os
    // caminhos e entre versões do WAHA, e fazia a mesma mensagem virar duas
    // linhas. Ver `@/adapto/whatsapp-groups/message-key`.
    id: stanzaMessageId(payload.id!),
    timestamp: String(payload.timestamp ?? Math.floor(Date.now() / 1000)),
    ...(payload.replyTo?.id ? { context: { id: payload.replyTo.id } } : {}),
  }

  if (payload.hasMedia && payload.media?.url) {
    const type = mediaType(payload.media, payload._data?.type)
    const entry: Record<string, unknown> = {
      id: encodeWahaMediaId(payload.media.url),
      mime_type: payload.media.mimetype || 'application/octet-stream',
    }
    if (type !== 'audio' && type !== 'sticker' && payload.body) entry.caption = payload.body
    if (type === 'document' && payload.media.filename) entry.filename = payload.media.filename
    return { ...base, type, [type]: entry }
  }

  if (payload.location?.latitude != null && payload.location.longitude != null) {
    return {
      ...base,
      type: 'location',
      location: {
        latitude: payload.location.latitude,
        longitude: payload.location.longitude,
        name: payload.location.name,
        address: payload.location.address,
      },
    }
  }

  const text = payload.body?.trim()
  if (!text) {
    if (payload.hasMedia) return { ...base, type: 'text', text: { body: '[Media unavailable]' } }
    return null
  }
  return { ...base, type: 'text', text: { body: text } }
}

function ackToStatus(payload: WahaPayload): string | null {
  switch (payload.ackName) {
    case 'ERROR':
      return 'failed'
    case 'SERVER':
      return 'sent'
    case 'DEVICE':
      return 'delivered'
    case 'READ':
    case 'PLAYED':
      return 'read'
  }
  switch (payload.ack) {
    case -1:
      return 'failed'
    case 1:
      return 'sent'
    case 2:
      return 'delivered'
    case 3:
    case 4:
      return 'read'
  }
  return null
}

async function matchOpenPrompt(
  accountId: string | null,
  phone: string,
  text: string,
): Promise<ReplyOption | null> {
  return matchOpenPromptFast({
    db: supabaseAdmin(),
    accountId,
    phone,
    text,
    fallbackLookup: () => (accountId ? openPromptFor(accountId, phone) : Promise.resolve(null)),
  })
}

type ToMetaOutcome =
  | { kind: 'meta'; body: Record<string, unknown> }
  | { kind: 'failure'; failure: LidResolutionFailure; senderRef: string | null }
  | null

async function toMetaBody(
  event: WahaEvent,
  accountId: string | null,
): Promise<ToMetaOutcome> {
  const payload = event.payload
  const meId = event.me?.id
  if (!payload || !meId) return null

  const myPhone = chatIdToPhone(meId)
  const metadata = { display_phone_number: myPhone, phone_number_id: myPhone }
  const wrap = (value: Record<string, unknown>): ToMetaOutcome => ({
    kind: 'meta',
    body: {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waha',
          changes: [
            {
              field: 'messages',
              value: { messaging_product: 'whatsapp', metadata, ...value },
            },
          ],
        },
      ],
    },
  })

  const asInteractiveReply = (
    phone: string,
    id: string,
    timestamp: number | undefined,
    picked: ReplyOption,
    name?: string,
  ) =>
    wrap({
      contacts: [{ profile: name ? { name } : {}, wa_id: phone }],
      messages: [
        {
          from: phone,
          id,
          timestamp: String(timestamp ?? Math.floor(Date.now() / 1000)),
          type: 'interactive',
          interactive: {
            type: 'button_reply',
            button_reply: { id: picked.id, title: picked.title },
          },
        },
      ],
    })

  if (event.event === 'poll.vote') {
    const vote = payload.vote
    const pollId = payload.poll?.id
    const chosen = vote?.selectedOptions?.[0]
    if (!vote?.id || !vote.from || !pollId || !chosen) return null
    if (vote.fromMe || !payload.poll?.fromMe || isIgnoredChat(vote.from)) return null
    const resolved = await phoneFor(vote.from, payload, {
      direction: 'inbound',
      accountId,
      myPhone,
    })
    if (!resolved.phone) {
      return resolved.failure
        ? { kind: 'failure', failure: resolved.failure, senderRef: vote.from }
        : null
    }
    const phone = resolved.phone
    const options = await promptByMessageId(pollId)
    const picked = options ? matchOption(options, chosen) : null
    if (!picked) {
      console.warn('[waha-webhook] poll vote did not match a stored prompt:', pollId)
      return null
    }
    // A changed vote reuses the vote id; the timestamp keeps it from being
    // dropped as a duplicate delivery.
    return asInteractiveReply(phone, `${vote.id}:${vote.timestamp ?? ''}`, vote.timestamp, picked)
  }

  if (!payload.id) return null

  if (event.event === 'message.ack') {
    if (!payload.fromMe) return null
    const status = ackToStatus(payload)
    const peer = payload.to ?? payload.from
    if (!status || isIgnoredChat(peer)) return null
    const resolved = await phoneFor(peer!, payload, {
      direction: 'outbound',
      accountId,
      myPhone,
    })
    if (!resolved.phone) return null
    const phone = resolved.phone
    return wrap({
      statuses: [
        {
          // Mesma normalização do `id` da mensagem: o ack precisa casar com
          // a linha gravada pelo envio, que tem o stanza sem participante.
          id: stanzaMessageId(payload.id),
          status,
          timestamp: String(payload.timestamp ?? Math.floor(Date.now() / 1000)),
          recipient_id: phone,
        },
      ],
    })
  }

  if (event.event === 'message' || event.event === 'message.any') {
    // Mensagem enviada pelo próprio número.
    //
    // Elas chegam de dois jeitos, e cada um precisa de um caminho:
    //
    //   grupo      — `from` é o JID do grupo; basta prefixar e usar o nome
    //                do grupo.
    //   individual — `from` é o LID do PRÓPRIO número e `to` vem nulo. O
    //                contato está em `_data.Info.Chat`, e o LID precisa ser
    //                traduzido para telefone antes de virar conversa.
    //
    // Em ambos, a inserção é idempotente por (conversation_id, message_id)
    // com `ignoreDuplicates` (migração 037): o eco de uma mensagem que o
    // próprio CRM enviou cai como replay, não como linha nova.
    if (payload.fromMe) {
      if (isGroupChatId(payload.from)) {
        const groupKey = groupPhoneKey(payload.from!)
        const message = buildMetaMessage(payload, groupKey)
        if (!message) return null
        const groupName = await fetchGroupName(payload.from!)
        // Mesmo contrato do bloco de cliente: null = preserva o nome que
        // já está no banco, em vez de gravar o fallback.
        const groupContactProfile = groupDisplayName(groupName)
          ? { profile: { name: groupDisplayName(groupName) as string } }
          : {}
        return wrap({
          contacts: [
            { ...groupContactProfile, wa_id: groupKey },
          ],
          // Marca a origem para o handler gravar `sender_type = 'agent'`
          // em vez de 'customer'. Campo fora do padrão Meta de propósito:
          // o handler o lê e não repassa a mais ninguém.
          messages: [{ ...message, crm_sender: 'agent' }],
        })
      }

      // Individual: descobre com quem é a conversa.
      const peer = contactIdForFromMe(payload)
      if (!peer) return null

      const resolved = await phoneFor(peer, payload, {
        direction: 'outbound',
        accountId,
        myPhone,
      })
      if (!resolved.phone) {
        return resolved.failure
          ? { kind: 'failure', failure: resolved.failure, senderRef: peer }
          : null
      }
      const phone = resolved.phone

      const message = buildMetaMessage(payload, phone)
      if (!message) return null

      return wrap({
        contacts: [{ profile: {}, wa_id: phone }],
        messages: [{ ...message, crm_sender: 'agent' }],
      })
    }
    if (isIgnoredChat(payload.from)) return null

    // Grupo: o identificador é o JID do grupo (não um telefone) e o nome
    // vem do endpoint de grupos do WAHA — o evento de mensagem não o
    // carrega (ver src/adapto/whatsapp-groups/server.ts).
    if (isGroupChatId(payload.from)) {
      const groupKey = groupPhoneKey(payload.from!)
      const message = buildMetaMessage(payload, groupKey)
      if (!message) return null
      const groupName = await fetchGroupName(payload.from!)

      // AUTOR DA MENSAGEM (migração 069).
      //
      // O formato Meta não tem onde guardar "quem, dentro do grupo, mandou
      // isto" — a Cloud API oficial não expõe grupos, então o schema nunca
      // precisou do campo. Carregamos o autor num campo próprio do payload
      // (o mesmo recurso que `crm_sender` já usa logo acima) e o handler
      // Meta o persiste sem precisar entender de grupo.
      //
      // Sem isso, todo membro externo virava `sender_type='customer'` sem
      // nome, e uma thread com seis participantes parecia um monólogo.
      const author = messageAuthorFrom(payload, { isGroup: true })
      const withAuthor = author
        ? {
            ...message,
            author_name: author.name,
            author_wa_id: author.waId,
            author_phone: author.phone,
          }
        : message

      // O nome do contato do grupo SÓ é enviado quando o WAHA o soube.
      // `groupDisplayName` devolve null quando não há nome — e gravar o
      // fallback '(grupo sem nome)' por cima de um nome bom era o bug do
      // 19/11: uma consulta ao WAHA falhando apagava a identidade do grupo
      // no CRM inteiro. O handler Meta não atualiza o nome quando o campo
      // vem vazio, então null = preserva o que já está lá.
      const groupContactProfile = groupDisplayName(groupName)
        ? { profile: { name: groupDisplayName(groupName) as string } }
        : {}

      return wrap({
        contacts: [
          { ...groupContactProfile, wa_id: groupKey },
        ],
        messages: [withAuthor],
      })
    }

    const resolved = await phoneFor(payload.from!, payload, {
      direction: 'inbound',
      accountId,
      myPhone,
    })
    if (!resolved.phone) {
      console.warn('[waha-webhook] could not resolve a phone number for', payload.from, resolved.failure?.code)
      return resolved.failure
        ? { kind: 'failure', failure: resolved.failure, senderRef: payload.from ?? null }
        : null
    }
    const phone = resolved.phone
    const name =
      payload._data?.Info?.PushName ??
      payload._data?.notifyName ??
      payload._data?.pushName

    // Button / list taps, and typed answers ("2", "Sim") to our last prompt.
    let picked: ReplyOption | null = nativeReply(payload._data)
    if (!picked && !payload.hasMedia && payload.body) {
      picked = await matchOpenPrompt(accountId, phone, payload.body)
    }
    if (picked) {
      return asInteractiveReply(phone, payload.id, payload.timestamp, picked, name)
    }

    const message = buildMetaMessage(payload, phone)
    if (!message) return null
    return wrap({
      contacts: [{ profile: name ? { name } : {}, wa_id: phone }],
      messages: [message],
    })
  }

  if (event.event === 'message.reaction') {
    if (payload.fromMe || isIgnoredChat(payload.from) || isGroupChatId(payload.from)) return null
    const target = payload.reaction?.messageId
    if (!target) return null
    const resolved = await phoneFor(payload.from!, payload, {
      direction: 'inbound',
      accountId,
      myPhone,
    })
    // Reações não são críticas: se o remetente/LID não puder ser resolvido,
    // ignoramos silenciosamente (como em `message.ack`) para não poluir a
    // Central de Erros.
    if (!resolved.phone) return null
    const phone = resolved.phone
    return wrap({
      contacts: [{ profile: {}, wa_id: phone }],
      messages: [
        {
          from: phone,
          id: stanzaMessageId(payload.id ?? ''),
          timestamp: String(payload.timestamp ?? Math.floor(Date.now() / 1000)),
          type: 'reaction',
          reaction: { message_id: target, emoji: payload.reaction?.text ?? '' },
        },
      ],
    })
  }

  return null
}

export async function POST(request: Request) {
  const wahaReceivedAtMs = Date.now()
  if (!isWahaMode()) {
    return NextResponse.json({ error: 'WAHA mode is disabled (WAHA_URL not set)' }, { status: 404 })
  }
  if (!tokenOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }

  let event: WahaEvent
  try {
    event = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const secret = parseAppSecrets(process.env.META_APP_SECRET)[0]
  if (!secret) {
    console.error('[waha-webhook] META_APP_SECRET must be set (any value) to bridge events.')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  // Deduplicação imediata de entregas simultâneas `message` + `message.any`
  // antes de qualquer consulta ao Supabase ou chamada ao WAHA.
  const isReprocess = Boolean(request.headers.get('x-adapto-reprocess-error-id'))
  const isBackfill = request.headers.get('x-adapto-backfill') === '1'
  let dedupKey: string | null = null
  if (
    !isReprocess &&
    !isBackfill &&
    (event.event === 'message' || event.event === 'message.any') &&
    event.payload?.id
  ) {
    dedupKey = buildWahaDedupKey({
      session: event.session,
      messageId: stanzaMessageId(event.payload.id),
      fromMe: event.payload.fromMe,
    })
    if (!claimWahaMessageDedup(dedupKey)) {
      return NextResponse.json({ status: 'deduped' }, { status: 200 })
    }
  }

  const myPhone = event.me?.id ? chatIdToPhone(event.me.id) : ''
  let accountId: string | null = null
  if (myPhone) {
    const { data: cfgRows, error: cfgErr } = await getCachedWhatsappConfigRows(supabaseAdmin(), myPhone)
    if (cfgErr) {
      if (dedupKey) releaseWahaMessageDedup(dedupKey)
      return NextResponse.json({ error: 'Account lookup failed' }, { status: 503 })
    }
    accountId = cfgRows && cfgRows.length === 1 ? cfgRows[0].account_id : null
    if (!accountId) {
      if (dedupKey) releaseWahaMessageDedup(dedupKey)
      return NextResponse.json({ status: 'ignored' })
    }
    try {
      if ((await getWhatsAppGateway(accountId)).kind !== 'waha') {
        if (dedupKey) releaseWahaMessageDedup(dedupKey)
        return NextResponse.json({ status: 'inactive' })
      }
    } catch {
      if (dedupKey) releaseWahaMessageDedup(dedupKey)
      return NextResponse.json({ error: 'Gateway lookup failed' }, { status: 503 })
    }
  }

  if (event.event === 'call.received') {
    const payload = event.payload
    const meId = event.me?.id
    if (!payload || !meId || isIgnoredChat(payload.from) || isGroupChatId(payload.from)) {
      return NextResponse.json({ status: 'ignored' }, { status: 200 })
    }
    const resolvedCall = payload.from
      ? await phoneFor(payload.from, payload, {
          direction: 'inbound',
          accountId,
          myPhone,
        })
      : null
    const replyTarget = resolvedCall?.phone ?? null
    const result = await handleWahaCallReceived({
      db: supabaseAdmin(),
      myPhone,
      callId: payload.id,
      from: payload.from,
      fromMe: payload.fromMe,
      isGroup: payload.isGroup,
      replyTarget,
    })
    return NextResponse.json({ ...result, status: result.action }, { status: 200 })
  }

  if (event.event === 'message.edited') {
    const payload = event.payload
    const meId = event.me?.id
    const parsed = parseWahaEditEvent(payload)
    if (!parsed || !meId || isIgnoredChat(payload?.from)) {
      return NextResponse.json({ status: 'ignored' }, { status: 200 })
    }

    const db = supabaseAdmin()
    const editAccountId = accountId ?? (await resolveAccountIdByPhone(chatIdToPhone(meId)))
    if (!editAccountId) {
      return NextResponse.json({ status: 'ignored' }, { status: 200 })
    }

    type MatchedRow = {
      id: string
      conversation_id: string
      content_type: string
      conversations: { account_id: string } | { account_id: string }[] | null
    }

    const belongsToAccount = (row: MatchedRow) => {
      const conv = Array.isArray(row.conversations)
        ? row.conversations[0]
        : row.conversations
      return conv?.account_id === editAccountId
    }

    let target: MatchedRow | null = null

    const exactCandidates = parsed.stanzaId
      ? Array.from(new Set([...parsed.candidateMessageIds, parsed.stanzaId]))
      : parsed.candidateMessageIds

    if (exactCandidates.length > 0) {
      const { data: exactRows } = await db
        .from('messages')
        .select('id, conversation_id, content_type, conversations!inner(account_id)')
        .in('message_id', exactCandidates)
        .limit(5)
      target =
        ((exactRows as MatchedRow[] | null) ?? []).find(belongsToAccount) ?? null
    }

    if (!target && parsed.stanzaId) {
      const { data: suffixRows } = await db
        .from('messages')
        .select('id, conversation_id, content_type, conversations!inner(account_id)')
        .like('message_id', `%_${parsed.stanzaId}`)
        .limit(5)
      target =
        ((suffixRows as MatchedRow[] | null) ?? []).find(belongsToAccount) ?? null
    }

    if (!target || target.content_type === 'deleted') {
      return NextResponse.json({ status: 'ignored' }, { status: 200 })
    }

    await db
      .from('messages')
      .update({
        content_text: parsed.newText,
        edited_at: parsed.editedAt,
      })
      .eq('id', target.id)

    const { data: latest } = await db
      .from('messages')
      .select('id')
      .eq('conversation_id', target.conversation_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (latest?.id === target.id) {
      await db
        .from('conversations')
        .update({ last_message_text: parsed.newText })
        .eq('id', target.conversation_id)
    }

    return NextResponse.json({ status: 'edited', id: target.id }, { status: 200 })
  }

  const syncReprocess = request.headers.get('x-adapto-sync-reprocess') === '1'
  const backfill = request.headers.get('x-adapto-backfill') === '1'

  let outcome: ToMetaOutcome
  try {
    outcome = await toMetaBody(event, accountId)
  } catch (err) {
    if (dedupKey) releaseWahaMessageDedup(dedupKey)
    const errorMessage =
      err instanceof Error ? err.message : 'Erro inesperado ao traduzir evento WAHA.'
    if (isReprocess || syncReprocess) {
      return NextResponse.json(
        {
          status: 'reprocess_failed',
          errorCode: 'waha_bridge_exception',
          errorMessage,
        },
        { status: 500 },
      )
    }
    if (accountId && event.event !== 'message.reaction') {
      await recordSystemError(supabaseAdmin(), {
        accountId,
        source: 'waha_webhook',
        category: 'webhook_processing',
        severity: 'error',
        eventType: event.event ?? null,
        senderRef: event.payload?.from ?? null,
        senderName:
          event.payload?._data?.Info?.PushName ??
          event.payload?._data?.notifyName ??
          event.payload?._data?.pushName ??
          null,
        messagePreview: buildMessagePreview(event.payload),
        errorCode: 'waha_bridge_exception',
        errorMessage,
        rawPayload: event,
      })
    }
    return NextResponse.json({ status: 'error_logged', errorCode: 'waha_bridge_exception' }, { status: 200 })
  }

  if (!outcome) return NextResponse.json({ status: 'ignored' }, { status: 200 })

  if (outcome.kind === 'failure') {
    if (dedupKey) releaseWahaMessageDedup(dedupKey)
    if (isReprocess) {
      return NextResponse.json(
        {
          status: 'reprocess_failed',
          errorCode: outcome.failure.code,
          errorMessage: outcome.failure.message,
          diagnostics: outcome.failure.diagnostics,
        },
        { status: 200 },
      )
    }

    const senderName =
      event.payload?._data?.Info?.PushName ??
      event.payload?._data?.notifyName ??
      event.payload?._data?.pushName ??
      null

    let errorId: string | null = null
    if (accountId && event.event !== 'message.reaction') {
      errorId = await recordSystemError(supabaseAdmin(), {
        accountId,
        source: 'waha_webhook',
        category: errorCategoryFor(outcome.failure.code),
        severity: 'error',
        eventType: event.event ?? null,
        senderRef: outcome.senderRef,
        senderName,
        messagePreview: buildMessagePreview(event.payload),
        errorCode: outcome.failure.code,
        errorMessage: outcome.failure.message,
        diagnostics: outcome.failure.diagnostics as unknown as Record<string, unknown>,
        rawPayload: event,
      })
    }

    return NextResponse.json(
      {
        status: 'error_logged',
        errorId,
        errorCode: outcome.failure.code,
      },
      { status: 200 },
    )
  }

  const raw = JSON.stringify(outcome.body)
  const signature =
    'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')

  const forwardHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-hub-signature-256': signature,
    'x-waha-received-at': String(wahaReceivedAtMs),
  }
  if (syncReprocess) forwardHeaders['x-adapto-sync-reprocess'] = '1'
  if (backfill) forwardHeaders['x-adapto-backfill'] = '1'

  return metaWebhookPost(
    new Request(new URL('/api/whatsapp/webhook', request.url), {
      method: 'POST',
      headers: forwardHeaders,
      body: raw,
    }),
  )
}
