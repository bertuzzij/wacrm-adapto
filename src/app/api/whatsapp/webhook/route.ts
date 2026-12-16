import { NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import {
  hasUsableIdentity,
  identityDisplayName,
  resolveInboundIdentity,
  type WaContactPayload,
  type WaIdentity,
} from '@/lib/whatsapp/wa-identity'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { enrichContact } from '@/adapto/contact-sync/enrich'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { resumeAwaitingReply, runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { ensureMessageTranscript } from '@/lib/ai/ensure-transcript'
import { dispatchInboundToAiOrchestrator } from '@/adapto/ai-orchestration/server/orchestrator'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { sendPushToAccount } from '@/adapto/push/sender'
import { buildPushPayload } from '@/adapto/push/payload'
import { getT } from '@/lib/i18n/translate'
import { APP_NAME } from '@/adapto/brand'
import { isWahaMediaId, isWahaMode } from '@/lib/whatsapp/waha'
import { astraBareMessageId, astraMediaReference } from '@/adapto/whatsapp-gateways/astracalls'
import { getCachedWhatsappConfigRows } from '@/adapto/webhook-perf/cache'
import { findExistingContactWithConversation } from '@/adapto/webhook-perf/fast-lookup'
import { logWebhookPerf } from '@/adapto/webhook-perf/perf-log'
import { recordSystemError } from '@/adapto/system-errors/server'
import { ensureInboundDeal } from '@/adapto/pipeline-intake/server'
import { cancelScheduledMessagesOnInboundReply } from '@/adapto/agenda/server/dispatcher'
import { getAccountEntitlements } from '@/adapto/entitlements/server'
import type { ContentType } from '@/types'

/**
 * Rótulos do aviso, resolvidos uma vez por processo a partir do dicionário
 * da instalação (o idioma é fixado em build time).
 *
 * O aviso aparece FORA do app — na tela de bloqueio — então precisa estar
 * no idioma do usuário; os padrões do módulo são em inglês.
 */
const pushLabels = (() => {
  const t = getT('Settings.browserNotifications.labels')
  return {
    fallbackTitle: t('fallbackTitle'),
    image: t('image'),
    audio: t('audio'),
    video: t('video'),
    document: t('document'),
    location: t('location'),
    template: t('template'),
  }
})()

import {
  applyBroadcastRecipientStatus,
  flagBroadcastReply,
} from '@/lib/whatsapp/broadcast-recipient-webhook'
import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from '@/lib/whatsapp/template-webhook'
import { applyMessageStatus } from '@/lib/whatsapp/message-status-sync'

// The `after()` callback in POST runs within this route's max duration.
// Inbound processing can fan out to per-media Meta verification calls, so
// give it headroom beyond the platform default (Vercel clamps this to the
// plan's ceiling). Tune as needed.
export const maxDuration = 60

// Lazy-initialized to avoid build-time crash when env vars are missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

interface WhatsAppMessage {
  id: string
  /**
   * Sender's phone number. **Optional since Meta's username rollout** —
   * a sender who has adopted a WhatsApp username and has no recent
   * interaction history with this business arrives with no phone number
   * at all, identified only by `from_user_id` (issue #519). See
   * `@/lib/whatsapp/wa-identity`.
   */
  from?: string
  /** Sender's business-scoped user ID (BSUID). */
  from_user_id?: string
  /** Sender's portfolio-level BSUID. */
  from_parent_user_id?: string
  timestamp: string
  type: string
  text?: { body: string }
  image?: { id: string; mime_type: string; caption?: string }
  video?: { id: string; mime_type: string; caption?: string }
  document?: { id: string; mime_type: string; filename?: string; caption?: string }
  audio?: { id: string; mime_type: string }
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  /**
   * Set when the customer taps a button or list row on an interactive
   * message we sent. `button_reply.id` / `list_reply.id` is whatever id
   * we put on the button/row when sending — the Flows engine uses this
   * to advance the per-contact run.
   */
  interactive?: {
    type: 'button_reply' | 'list_reply'
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
  }
  /**
   * Set when the customer taps a QUICK_REPLY button on a *template*
   * message — a broadcast, or any template send. Meta uses a different
   * envelope from `interactive` above: `type: 'button'`, the label in
   * `button.text`, and the payload configured on the template's button
   * in `button.payload` (Meta's own template editor doesn't ask for a
   * payload and mirrors the label into it).
   */
  button?: { text?: string; payload?: string }
  /** Present when the customer swipe-replies to one of our messages. */
  context?: { id: string }
}

/** One entry of a failed status's `errors` array, as Meta sends it. */
interface MetaStatusError {
  code: number
  title: string
  message?: string
  error_data?: { details?: string }
  href?: string
}

interface WhatsAppWebhookEntry {
  id: string
  changes: Array<{
    value: {
      messaging_product: string
      metadata: {
        display_phone_number: string
        phone_number_id: string
      }
      contacts?: Array<{
        profile: { name?: string; username?: string }
        /** Absent for a username-only sender — see WhatsAppMessage.from. */
        wa_id?: string
        user_id?: string
        parent_user_id?: string
      }>
      messages?: WhatsAppMessage[]
      statuses?: Array<{
        id: string
        status: string
        timestamp: string
        recipient_id: string
        /**
         * Only present when `status === 'failed'`. Meta's reason for the
         * failure — `code` is a stable numeric error code (e.g. 131049),
         * `title` a short label, `error_data.details` the human-readable
         * explanation. See #535.
         */
        errors?: MetaStatusError[]
      }>
    }
    field: string
  }>
}

// GET - Webhook verification
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('hub.mode')
    const challenge = searchParams.get('hub.challenge')
    const verifyToken = searchParams.get('hub.verify_token')

    if (mode !== 'subscribe' || !challenge || !verifyToken) {
      return NextResponse.json(
        { error: 'Missing verification parameters' },
        { status: 400 }
      )
    }

    // Fetch all whatsapp configs to check verify tokens
    const { data: configs, error: configError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('id, verify_token')

    if (configError || !configs) {
      console.error('Error fetching configs for verification:', configError)
      return NextResponse.json(
        { error: 'Verification failed' },
        { status: 403 }
      )
    }

    // Check if any config's verify_token matches. Also collect the
    // matching row so we can opportunistically upgrade its token to
    // GCM if it was still in the legacy CBC format.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let matchedConfig: any = null
    for (const config of configs) {
      if (!config.verify_token) continue
      try {
        if (verifyTokenMatches(decrypt(config.verify_token), verifyToken)) {
          matchedConfig = config
          break
        }
      } catch {
        // Malformed / wrong-key token row — skip it and keep checking.
      }
    }

    if (matchedConfig) {
      // Fire-and-forget GCM upgrade. Safe to run on every subscribe
      // since it's a no-op once the column is already GCM.
      if (isLegacyFormat(matchedConfig.verify_token)) {
        void supabaseAdmin()
          .from('whatsapp_config')
          .update({ verify_token: encrypt(verifyToken) })
          .eq('id', matchedConfig.id)
          .then(({ error }: { error: unknown }) => {
            if (error) {
              console.warn(
                '[webhook] verify_token GCM upgrade failed:',
                (error as { message?: string })?.message ?? error,
              )
            }
          })
      }
      // Return challenge as plain text
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    return NextResponse.json(
      { error: 'Verification token mismatch' },
      { status: 403 }
    )
  } catch (error) {
    console.error('Error in webhook GET verification:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST - Receive messages
export async function POST(request: Request) {
  // Read raw body first so we can HMAC-verify the exact bytes Meta
  // signed. request.json() would re-encode and break the signature.
  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    console.warn('[webhook] rejected oversized payload')
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  const signature = request.headers.get('x-hub-signature-256')

  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    // 401 (not 200) — we want Meta's delivery dashboard to show failures
    // loudly if a misconfiguration causes signatures to stop matching,
    // rather than silently eating events.
    console.warn('[webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: WhatsAppWebhookEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Process AFTER the response so we ack Meta within their ~20s timeout
  // (a slow ack triggers Meta retries + duplicate inserts), while still
  // guaranteeing the work runs to completion.
  //
  // This MUST use `after()` rather than a detached `processWebhook(body)`
  // promise: on serverless platforms (we run on Vercel) the function can
  // be frozen or terminated the moment the response is sent, so a floating
  // promise's DB writes are not guaranteed to finish. That dropped a
  // non-deterministic *subset* of inbound messages — contacts/conversations
  // were created but the message insert never landed, leaving conversations
  // that show in the inbox with an empty thread, and no logs to explain it
  // (see issue #301). `after()` hands the callback to the runtime, which
  // keeps the function alive until it resolves (within the route's
  // maxDuration).
  const rawWahaReceivedAt = Number(request.headers.get('x-waha-received-at'))
  const wahaReceivedAtMs =
    Number.isFinite(rawWahaReceivedAt) && rawWahaReceivedAt > 0
      ? rawWahaReceivedAt
      : null
  const syncReprocess = request.headers.get('x-adapto-sync-reprocess') === '1'
  const backfill = request.headers.get('x-adapto-backfill') === '1'
  // Sessão AstraCalls enviada pelo processador interno (events.ts), para
  // que o enrich do contato saiba onde buscar nome e foto no gateway certo.
  const astraSession = request.headers.get('x-adapto-astra-session')?.trim() || null

  if (syncReprocess) {
    try {
      await processWebhook(body, { wahaReceivedAtMs, syncReprocess: true, backfill, astraSession })
      return NextResponse.json({ status: 'processed' }, { status: 200 })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Erro ao processar webhook.'
      console.error('[webhook] sync reprocess failed:', msg)
      return NextResponse.json(
        {
          status: 'processing_failed',
          errorCode: 'webhook_processing_failed',
          errorMessage: msg,
        },
        { status: 500 },
      )
    }
  }

  after(async () => {
    try {
      await processWebhook(body, { wahaReceivedAtMs, syncReprocess: false, backfill, astraSession })
    } catch (error) {
      console.error('Error processing webhook:', error)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}

async function resolveAccountForPhoneNumber(
  phoneNumberId: string | undefined
): Promise<string | null> {
  if (!phoneNumberId) return null
  const { data, error } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)

  if (error) {
    console.error('Error resolving account for status update:', phoneNumberId, error)
    return null
  }
  if (!data || data.length !== 1) {
    console.error(
      `Status update for phone_number_id ${phoneNumberId} matched ${data?.length ?? 0} configs; message statuses skipped`
    )
    return null
  }
  return data[0].account_id
}

function metaTimestampToIso(timestamp: string): string | null {
  const seconds = Number.parseInt(timestamp, 10)
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null
}

interface ProcessWebhookOptions {
  wahaReceivedAtMs?: number | null
  syncReprocess?: boolean
  backfill?: boolean
  astra?: boolean
  astraSession?: string | null
}

async function processWebhook(
  body: { entry?: WhatsAppWebhookEntry[] },
  opts: ProcessWebhookOptions = {},
) {
  const {
    wahaReceivedAtMs = null,
    syncReprocess = false,
    backfill = false,
    astraSession = null,
  } = opts
  if (!body.entry) return

  for (const entry of body.entry) {
    for (const change of entry.changes) {
      // Template-lifecycle events (status / quality / components
      // updates from Meta) come in on a different change.field and
      // have a different value shape — route them through the
      // dedicated handler. Skip the messaging branches below so we
      // don't try to read message-shaped fields off a template event.
      // `entry.id` is the WABA id for template events — the handler
      // needs it to resolve the owning account when the template has
      // no local row yet (#534).
      if (isTemplateWebhookField(change.field)) {
        await handleTemplateWebhookChange(
          {
            field: change.field,
            value: change.value as unknown,
            wabaId: entry.id,
          },
          supabaseAdmin(),
        )
        continue
      }

      const value = change.value

      // Handle status updates
      if (value.statuses) {
        const statusAccountId = await resolveAccountForPhoneNumber(
          value.metadata?.phone_number_id
        )
        for (const status of value.statuses) {
          await handleStatusUpdate(status, statusAccountId)
        }
      }

      // Handle incoming messages
      if (!value.messages || !value.contacts) continue

      const phoneNumberId = value.metadata.phone_number_id

      // Find user's config by phone_number_id. `.single()` returns
      // PGRST116 for both 0 rows AND ≥2 rows — distinguish them so
      // operators see the real cause in logs. ≥2 rows shouldn't happen
      // post-migration 013 (UNIQUE constraint), but a row created
      // before the constraint, or a race, would still surface here.
      const { data: configRows, error: configError } = isWahaMode()
        ? await getCachedWhatsappConfigRows(supabaseAdmin(), phoneNumberId)
        : await supabaseAdmin()
            .from('whatsapp_config')
            .select('*')
            .eq('phone_number_id', phoneNumberId)

      if (configError) {
        console.error(
          'Error fetching whatsapp_config for phone_number_id:',
          phoneNumberId,
          configError
        )
        continue
      }

      if (!configRows || configRows.length === 0) {
        console.error('No config found for phone_number_id:', phoneNumberId)
        continue
      }

      if (configRows.length > 1) {
        console.error(
          `Multiple configs (${configRows.length}) found for phone_number_id:`,
          phoneNumberId,
          '— inbound message dropped. Resolve duplicates so each number maps to a single account.',
          'Account owners:',
          configRows.map((r: { account_id: string; user_id: string }) => `${r.account_id} (admin ${r.user_id})`)
        )
        continue
      }

      const config = configRows[0]

      const decryptedAccessToken = decrypt(config.access_token)

      for (let i = 0; i < value.messages.length; i++) {
        const message = value.messages[i]
        const contact = value.contacts[i] || value.contacts[0]

        await processMessage(
          message,
          contact,
          // Tenancy — drives every contact / conversation lookup
          // and the engines' active-row dispatch.
          config.account_id,
          // Audit / sender-of-record — used as the user_id on row
          // inserts that need it for NOT NULL FK compliance. Always
          // the admin who saved the WhatsApp config.
          config.user_id,
          decryptedAccessToken,
          // Default ON: the column is NOT NULL DEFAULT TRUE, but a row
          // read before migration 039 lands would have it undefined,
          // and losing attachments is the failure mode worth avoiding.
          config.mirror_inbound_media !== false,
          {
            wahaReceivedAtMs,
            syncReprocess,
            backfill,
            astra: entry.id === 'astracalls',
            astraSession,
          },
        )
      }
    }
  }
}

async function handleStatusUpdate(
  status: {
    id: string
    status: string
    timestamp: string
    recipient_id: string
    errors?: MetaStatusError[]
  },
  accountId: string | null
) {
  // Meta's reason for a failed send (#535). Only read on `failed`; a
  // later non-failed status for the same wamid leaves the error
  // columns alone rather than clearing them, so the reason survives.
  const failure =
    status.status === 'failed' && status.errors?.[0]
      ? {
          code: status.errors[0].code,
          title: status.errors[0].title,
          details: status.errors[0].error_data?.details ?? null,
        }
      : null

  if (failure) {
    console.warn(
      `WhatsApp message ${status.id} failed: [${failure.code}] ${failure.title}` +
        (failure.details ? ` — ${failure.details}` : '')
    )
  }

  const advancedMessages = accountId
    ? await applyMessageStatus(supabaseAdmin(), accountId, {
        wamid: status.id,
        status: status.status,
        failure,
        statusAt: metaTimestampToIso(status.timestamp),
      })
    : []

  // Webhook fan-out for this status change happens at the END of this
  // handler (after the broadcast mirror below), so a slow subscriber
  // endpoint can't delay the broadcast_recipients update.

  // 2) Mirror onto broadcast_recipients via whatsapp_message_id
  //    (added in migration 003). The aggregate trigger on
  //    broadcast_recipients re-derives the parent broadcast's
  //    sent/delivered/read/failed counts automatically.
  await applyBroadcastRecipientStatus(supabaseAdmin(), {
    whatsappMessageId: status.id,
    status: status.status,
    occurredAt: new Date(parseInt(status.timestamp) * 1000).toISOString(),
    failure,
  })

  // 3) Webhook fan-out for messages we store (inbox / API sends).
  //    Runs last so a slow subscriber can't delay the mirrors above.
  if (!accountId) return
  for (const advanced of advancedMessages) {
    await dispatchWebhookEvent(
      supabaseAdmin(),
      accountId,
      'message.status_updated',
      {
        whatsapp_message_id: status.id,
        conversation_id: advanced.conversation_id,
        status: status.status,
      }
    )
  }
}

/**
 * Flip the contact's most recent broadcast recipient row to `replied`
 * when it was sent within the reply window and isn't already replied.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(accountId: string, contactId: string) {
  try {
    await flagBroadcastReply(supabaseAdmin(), accountId, contactId)
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Resolve a Meta-side message_id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('message_id', metaId)
    .eq('conversation_id', conversationId)
    .maybeSingle()
  if (error) {
    console.error('[webhook] lookupInternalIdByMetaId failed:', error.message)
    return null
  }
  if (data?.id) return data.id

  // Compatibilidade bidirecional WAHA <-> AstraCalls: tenta casar o ID nu (stanza)
  // ou o formato legado serializado dentro da mesma conversa.
  const bare = astraBareMessageId(metaId)
  if (!bare || !/^[\w-]{6,200}$/.test(bare)) return null
  const escaped = bare.replace(/[\\%_]/g, '\\$&')
  const { data: fallbackRows, error: fallbackErr } = await supabaseAdmin()
    .from('messages')
    .select('id, message_id')
    .eq('conversation_id', conversationId)
    .or(`message_id.eq.${bare},message_id.like.%\\_${escaped},message_id.like.%\\_${escaped}\\_%`)
    .limit(5)
  if (fallbackErr) {
    console.error('[webhook] lookupInternalIdByMetaId fallback failed:', fallbackErr.message)
    return null
  }
  const matched = ((fallbackRows ?? []) as Array<{ id: string; message_id: string }>).filter(
    (row) => astraBareMessageId(row.message_id) === bare,
  )
  return matched.length === 1 ? matched[0].id : null
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

async function processMessage(
  message: WhatsAppMessage,
  contact: WaContactPayload | undefined,
  // Tenancy. Resolved from the matched whatsapp_config row; every
  // contact / conversation / message row created downstream is
  // stamped with this so any member of the account can see it.
  accountId: string,
  // Sender-of-record for inserts that need a NOT NULL user_id FK
  // (contacts, conversations). Always the admin who saved the
  // WhatsApp config; the choice is arbitrary post-017 but stable.
  configOwnerUserId: string,
  accessToken: string,
  // Per-account opt-out for the inbound-media mirror (migration 039).
  // See parseMessageContent for what it turns off.
  mirrorMedia: boolean,
  opts: ProcessWebhookOptions = {},
) {
  const { wahaReceivedAtMs = null, syncReprocess = false, backfill = false } = opts
  const webhookStartedAtMs = Date.now()
  const backgroundTasks: Promise<unknown>[] = []

  // Phone number OR business-scoped user ID — Meta sends only the
  // latter for a sender who has adopted a WhatsApp username (#519).
  const identity = resolveInboundIdentity(message, contact)
  if (!hasUsableIdentity(identity)) {
    // Neither key present. Creating a row anyway would mean an
    // unreachable contact that can never be matched again, so drop the
    // delivery loudly instead of silently accumulating them.
    console.error(
      '[webhook] inbound message carries neither a phone number nor a BSUID; skipping:',
      message.id
    )
    return
  }

  // Em modo WAHA, colapsa o lookup de contato + conversa em 1 única consulta
  // PostgREST (economiza 1 RTT Brasil <-> US-East por mensagem). Se o contato
  // ainda não existe ou não tem conversa, cai no caminho padrão abaixo.
  let contactOutcome: ContactOutcome | null = null
  let preloadedConversation: ContactRow | null = null

  if ((isWahaMode() || opts.astra) && !identity.waUserId && identity.phone) {
    const combined = await findExistingContactWithConversation(
      supabaseAdmin(),
      accountId,
      identity.phone,
      Boolean(identity.isGroup),
    )
    if (combined) {
      let existingContact = combined.contact
      const patch = contactIdentityPatch(existingContact, identity)
      if (patch) {
        existingContact = { ...existingContact, ...patch }
        backgroundTasks.push(
          Promise.resolve(
            supabaseAdmin()
              .from('contacts')
              .update({ ...patch, updated_at: new Date().toISOString() })
              .eq('id', existingContact.id),
          ).then(({ error: updateError }: { error: { message?: string } | null }) => {
            if (updateError) {
              console.error(
                '[webhook] contact identity backfill failed:',
                updateError.message,
              )
            }
          }),
        )
      }
      contactOutcome = { contact: existingContact, wasCreated: false }
      preloadedConversation = combined.conversation
    }
  }

  // Find or create contact
  if (!contactOutcome) {
    contactOutcome = await findOrCreateContact(
      accountId,
      configOwnerUserId,
      identity,
      backgroundTasks,
    )
  }
  if (!contactOutcome) return
  const contactRecord = contactOutcome.contact

  // Nome e foto do contato, buscados no WAHA.
  //
  // NÃO usa `after()`: este código já roda DENTRO do `after()` do POST
  // (processWebhook é chamado lá), e `after()` aninhado não é executado —
  // o primeiro teste em produção foi justamente o que revelou isso.
  //
  // Também não é aguardado no caminho crítico: a promessa fica solta de
  // propósito, e o `enrichContact` engole os próprios erros. A mensagem do
  // cliente não pode esperar uma consulta cosmética, e o comentário do
  // `after()` do POST garante que o processo continua vivo até o fim.
  //
  // O caso que isto resolve: contato antigo cujo nome nunca foi
  // sincronizado — a sincronização em lote lista os 200 chats mais
  // recentes, e um contato fora dessa janela ficava com o telefone como
  // nome para sempre, mesmo com o WhatsApp sabendo o nome certo.
  {
    const phoneDigits = (contactRecord.phone ?? '').replace(/\D/g, '')
    const needsName =
      !contactRecord.name?.trim() ||
      contactRecord.name.trim() === phoneDigits
    const needsPhoto =
      !contactRecord.avatar_url && !contactRecord.avatar_synced_at
    // O carimbo `avatar_synced_at` cobre nome e foto: depois de uma
    // tentativa completa não repetimos a consulta a cada mensagem (o
    // provedor limita usync e a maioria dos contatos não tem foto). Um
    // contato novo (ou nunca visto) tem o carimbo nulo e é enriquecido uma
    // vez; a sincronização em lote continua disponível para o resto.
    const profileNeverSynced = !contactRecord.avatar_synced_at
    const gateway = opts.astra
      ? opts.astraSession
        ? ({ kind: 'astracalls', session: opts.astraSession } as const)
        : null
      : isWahaMode()
        ? ({ kind: 'waha' } as const)
        : null
    if (
      gateway &&
      profileNeverSynced &&
      (needsName || needsPhoto) &&
      !contactRecord.phone?.startsWith('group:')
    ) {
      void enrichContact(supabaseAdmin(), {
        contactId: contactRecord.id,
        accountId: contactRecord.account_id,
        phone: contactRecord.phone,
        name: contactRecord.name,
        nameSource: contactRecord.name_source ?? null,
        waUserId: contactRecord.wa_user_id ?? null,
        avatarSyncedAt: contactRecord.avatar_synced_at ?? null,
        gateway,
      })
    }
  }

  // Find or create conversation
  const convResult = preloadedConversation
    ? { conversation: preloadedConversation, created: false }
    : await findOrCreateConversation(
        accountId,
        configOwnerUserId,
        contactRecord.id,
        identity.isGroup ? 'group' : 'direct',
      )
  if (!convResult) return
  const conversation = convResult.conversation

  // Emit conversation.created as soon as the thread is opened — BEFORE
  // the reaction short-circuit below — so a conversation first opened by
  // a reaction still fires the event, and a subscriber always sees the
  // thread open before its first message.received.
  if (convResult.created) {
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
    })
  }

  // Reactions short-circuit here — they aren't messages. We never insert
  // into `messages`, never bump unread_count, never update last_message_text.
  // Done before parseMessageContent so the media-URL fetch is skipped.
  if (message.type === 'reaction') {
    await handleReaction(message, conversation.id, contactRecord.id)
    if (backgroundTasks.length > 0) await Promise.allSettled(backgroundTasks)
    return
  }

  // Parse message content based on type
  const { contentText, mediaUrl, mediaType, interactiveReplyId, deferredMirror } =
    await parseMessageContent(
      message,
      accessToken,
      mirrorMedia ? { accountId } : null
    )

  // Resolve swipe-reply context if present. A missing parent is fine —
  // we just store NULL and the UI renders the message without a quote.
  let replyToInternalId: string | null = null
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      message.context.id,
      conversation.id
    )
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id
      )
    }
  }

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, media_type, template_name, message_id, status,
  //   created_at

  // The messages.content_type CHECK constraint (widened in migration 010
  // to add 'interactive' for button/list taps) allows:
  //   text, image, document, audio, video, location, template, interactive
  // Map incoming WhatsApp types that aren't in that list to the closest
  // allowed value so the INSERT doesn't fail with a constraint error.
  const ALLOWED_CONTENT_TYPES = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive',
  ])
  const contentType = ALLOWED_CONTENT_TYPES.has(message.type)
    ? message.type
    : message.type === 'sticker'
      ? 'image'         // stickers are images
      : message.type === 'button'
        ? 'interactive' // template quick-reply tap (issue #478)
        : 'text'        // reaction, unknown → text fallback

  const receivedAt = new Date(parseInt(message.timestamp) * 1000).toISOString()

  // Origem da mensagem. O webhook WAHA marca `crm_sender: 'agent'` numa
  // mensagem que o próprio número enviou (fromMe) dentro de um grupo —
  // sem isso ela seria gravada como se o cliente tivesse escrito.
  // Meta nunca manda este campo, então o caminho oficial segue igual.
  const senderType =
    (message as { crm_sender?: string }).crm_sender === 'agent'
      ? 'agent'
      : 'customer'

  // Autor do grupo: o bridge WAHA anexa `author_name` / `author_wa_id` /
  // `author_phone` ao objeto da mensagem (migração 069). Lemos de forma
  // defensiva e devolvemos as colunas só quando há valor — assim o INSERT
  // do caminho Meta não muda em nada.
  //
  // Mensagem NOSSA (`agent`) nunca recebe autor de grupo: quem enviou foi a
  // equipe, e `sender_id` já responde isso com precisão pelo perfil.
  const authorColumns = (msg: unknown): Record<string, string> => {
    if (senderType !== 'customer') return {}
    const raw = msg as {
      author_name?: unknown
      author_wa_id?: unknown
      author_phone?: unknown
    }
    const columns: Record<string, string> = {}
    for (const [field, column] of [
      ['author_name', 'author_name'],
      ['author_wa_id', 'author_wa_id'],
      ['author_phone', 'author_phone'],
    ] as const) {
      const value = raw[field]
      if (typeof value === 'string' && value.trim()) {
        columns[column] = value.trim()
      }
    }
    return columns
  }

  // Idempotent insert. Meta retries webhook deliveries (a slow ack, a
  // transient 5xx), and each retry replays the exact same message.id. The
  // unique index on (conversation_id, message_id) added in migration 037
  // makes a replay conflict; `ignoreDuplicates` turns that into an ON
  // CONFLICT DO NOTHING, and the `.select()` then returns the inserted row
  // ONLY on a genuine first insert — an empty result means this delivery
  // was a replay. This is the single idempotency boundary that must sit
  // BEFORE the unread bump and all downstream fan-out below (issue #367).
  const { data: insertedRows, error: msgError } = await supabaseAdmin()
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: senderType,
        content_type: contentType,
        content_text: contentText,
        media_url: mediaUrl,
        // Meta's MIME type for the attachment (migration 039). Was
        // discarded before, which forced the download path to guess an
        // extension from the fetched blob — impossible to do until the
        // bytes had already been fetched successfully.
        media_type: mediaType,
        message_id: message.id,
        status: 'delivered',
        created_at: receivedAt,
        reply_to_message_id: replyToInternalId,
        // Only populated for content_type='interactive'. Migration 010 added
        // the column; null for every other content_type so existing inserts
        // behave identically.
        interactive_reply_id: interactiveReplyId,
        // AUTOR EM CONVERSA DE GRUPO (migração 069).
        //
        // Vem do bridge WAHA num campo próprio do payload, porque o formato
        // Meta não tem onde representar "quem, dentro do grupo, mandou isto"
        // (a Cloud API oficial não expõe grupos). Ausente em conversa
        // individual e no caminho Meta — nesse caso fica NULL, que é o
        // valor correto.
        ...authorColumns(message),
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    )
    .select('id')

  if (msgError) {
    console.error('Error inserting message:', msgError)
    if (backgroundTasks.length > 0) await Promise.allSettled(backgroundTasks)
    if (syncReprocess) {
      throw new Error(`Falha ao gravar mensagem no banco: ${msgError.message}`)
    }
    if (isWahaMode() || opts.astra) {
      await recordSystemError(supabaseAdmin(), {
        accountId,
        source: 'whatsapp_webhook',
        category: 'webhook_processing',
        severity: 'error',
        eventType: message.type,
        senderRef: identity.phone || identity.waUserId || null,
        senderName: identity.name ?? null,
        messagePreview: contentText ?? `[${message.type}]`,
        errorCode: 'message_insert_failed',
        errorMessage: `Falha ao gravar mensagem recebida no banco: ${msgError.message}`,
        diagnostics: {
          messageId: message.id,
          conversationId: conversation.id,
          pgCode: (msgError as { code?: string }).code ?? null,
        },
        rawPayload: { message, contact },
      })
    }
    return
  }

  // Replayed delivery: the message already exists, so acknowledge it as a
  // no-op. Returning here is what keeps a retry from double-bumping unread,
  // re-advancing flows, re-firing automations, re-invoking AI handling, and
  // re-dispatching public webhooks (issue #367).
  if (!insertedRows || insertedRows.length === 0) {
    console.info(
      '[webhook] duplicate inbound message ignored (idempotent replay):',
      message.id
    )
    if (backgroundTasks.length > 0) await Promise.allSettled(backgroundTasks)
    return
  }

  const insertedAtMs = Date.now()
  const insertedMessageId = (insertedRows[0] as { id?: string } | undefined)?.id ?? null
  let pushMs: number | null = null
  let mirrorBgMs: number | null = null

  const postInsertTasks: Promise<unknown>[] = [...backgroundTasks]

  // Espelhamento assíncrono em background (modo WAHA): a mensagem já está
  // gravada e visível na Inbox via `/api/whatsapp/media/<id>`; agora copiamos
  // para o bucket durável `chat-media` e atualizamos `media_url` sem bloquear
  // a chegada da mensagem nem o disparo do Push.
  if (deferredMirror && insertedMessageId) {
    const mirrorTarget = deferredMirror
    const mirrorStartedAt = Date.now()
    postInsertTasks.push(
      (async () => {
        try {
          const info = await getMediaUrl({
            mediaId: mirrorTarget.mediaId,
            accessToken,
          })
          const mirrored = await mirrorInboundMedia({
            storage: supabaseAdmin().storage,
            accountId,
            mediaId: mirrorTarget.mediaId,
            downloadUrl: info.url,
            accessToken,
            mimeType: astraMediaReference(mirrorTarget.mediaId) ? mediaType ?? info.mimeType : info.mimeType,
            fileSize: info.fileSize,
            fileName: mirrorTarget.fileName,
            messageTimestamp: mirrorTarget.messageTimestamp,
          })
          if (mirrored) {
            const { error: updateErr } = await supabaseAdmin()
              .from('messages')
              .update({ media_url: mirrored })
              .eq('id', insertedMessageId)
            if (updateErr) {
              console.warn('[webhook] async media_url update failed:', updateErr.message)
            }
          }
          mirrorBgMs = Date.now() - mirrorStartedAt
        } catch (error) {
          console.error(
            `Failed to mirror WAHA media ${mirrorTarget.mediaId} in background:`,
            error instanceof Error ? error.message : error
          )
        }
      })()
    )
  }

  // Update conversation. The unread bump is done DB-side (migration 037's
  // bump_conversation_on_inbound) rather than as a read-modify-write of the
  // snapshot loaded above: two inbound messages for the same conversation
  // can process concurrently, and computing `snapshot + 1` in the app let
  // both reads see the same value and write the same increment, losing one
  // (issue #369). The RPC increments in a single UPDATE and refreshes the
  // last-message summary in the same statement.
  //
  // Uma mensagem que o próprio número enviou (fromMe em grupo) NÃO é
  // entrada: incrementar aqui faria a conversa aparecer como não-lida
  // para quem acabou de escrever nela. A função do banco sempre soma, então
  // a decisão fica nesta chamada.
  postInsertTasks.push(
    (async () => {
      const { error: convError } =
        senderType === 'agent'
          ? await supabaseAdmin()
              .from('conversations')
              .update({
                last_message_text: contentText || `[${message.type}]`,
                last_message_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq('id', conversation.id)
          : await supabaseAdmin().rpc('bump_conversation_on_inbound', {
              p_conversation_id: conversation.id,
              p_last_message_text: contentText || `[${message.type}]`,
            })

      if (convError) {
        console.error('Error updating conversation:', convError)
      }
    })()
  )

  if (senderType === 'agent' || backfill) {
    await Promise.allSettled(postInsertTasks)
    logWebhookPerf({
      messageId: message.id,
      contentType,
      senderType,
      waTimestampSec: Number.parseInt(message.timestamp, 10),
      wahaReceivedAtMs,
      webhookStartedAtMs,
      insertedAtMs,
      mirrorBgMs,
    })
    return
  }

  // Web Push (app fechado) disparado IMEDIATAMENTE após o INSERT, em paralelo
  // com o fan-out de fluxos/automações/IA — antes esperava ~10–12 consultas
  // sequenciais no Supabase antes sequer de chamar o OneSignal.
  const pushPayload = buildPushPayload({
    message: {
      conversation_id: conversation.id,
      sender_type: 'customer',
      content_type: contentType as ContentType,
      content_text: contentText,
    },
    contact: contactRecord,
    labels: pushLabels,
    appName: APP_NAME,
  })

  if (pushPayload) {
    postInsertTasks.push(
      (async () => {
        const pushResult = await sendPushToAccount(accountId, pushPayload)
        pushMs = Date.now() - insertedAtMs
        if (pushResult.sent === 0) {
          console.warn('[push] notificação não enviada:', {
            accountId,
            skipped: pushResult.skipped,
            reason: pushResult.reason,
          })
        }
      })()
    )
  }

  // Transcrição do áudio logo na chegada. Sem isto o áudio ficava como
  // `[Áudio]` para a IA e o auto-reply não tinha o que responder — a
  // transcrição só existia se um humano clicasse "Transcrever" na bolha.
  //
  // Best-effort e com teto de tempo: se a Groq estiver fora ou a conta não
  // tiver a chave, a mensagem segue sem transcrição e a próxima análise
  // tenta de novo (ensureTranscriptsForRows). O update grava `transcript`
  // e `transcribed_at` na própria linha.
  //
  // A promessa fica exposta em `audioTranscriptTask` para o pipeline de
  // bot aguardá-la antes de decidir responder: `postInsertTasks` roda em
  // `Promise.allSettled`, então sem essa espera o auto-reply poderia
  // consultar a conversa antes de a transcrição ser gravada.
  let audioTranscriptTask: Promise<string | null> | null = null
  if (
    contentType === 'audio' &&
    insertedMessageId &&
    mediaUrl &&
    // Sem legenda, `contentText` é nulo; só vale transcrever áudio puro.
    !(contentText ?? '').trim()
  ) {
    const audioMessageId = insertedMessageId
    const audioUrl = mediaUrl
    const audioMime = mediaType ?? null
    audioTranscriptTask = ensureMessageTranscript(
      supabaseAdmin(),
      accountId,
      {
        id: audioMessageId,
        media_url: audioUrl,
        media_type: audioMime,
      }
    ).catch((err) => {
      console.warn(
        '[webhook] audio transcription skipped for',
        audioMessageId,
        err instanceof Error ? err.message : err
      )
      return null
    })
    postInsertTasks.push(audioTranscriptTask)
  }

  // A customer writing again re-opens the thread (issue #409).
  postInsertTasks.push(reopenClosedConversation(supabaseAdmin(), conversation))

  // If this contact was a recent broadcast recipient, flag the reply.
  postInsertTasks.push(flagBroadcastReplyIfAny(accountId, contactRecord.id))

  // Public API message.received webhook can run concurrently after INSERT.
  postInsertTasks.push(
    dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
      whatsapp_message_id: message.id,
      content_type: contentType,
      text: contentText,
    })
  )

  // ============================================================
  // Pipeline intake -> Flow runner -> waiting automation -> triggers -> AI reply.
  // Ensures the open deal exists in the initial stage before any bot replies
  // so `advanceDealOnBotReply` can move it cleanly into the automated stage.
  // Runs in parallel with bump/reopen/broadcast/push/media-mirror above.
  // ============================================================
  const botPipelineTask = (async () => {
    // A transcrição do áudio roda em paralelo acima. O auto-reply e os
    // fluxos que respondem por texto precisam dela antes de ler a
    // conversa — sem esta espera leriam `[Áudio sem transcrição]`.
    if (audioTranscriptTask) {
      await audioTranscriptTask
    }

    await cancelScheduledMessagesOnInboundReply(supabaseAdmin(), {
      accountId,
      contactId: contactRecord.id,
      conversationId: conversation.id,
      isBackfill: backfill,
    })

    const entitlements = await getAccountEntitlements(accountId)
    const {
      pipelines: pipelinesEnabled,
      flows: flowsEnabled,
      automations: automationsEnabled,
      ai_agents: aiEnabled,
    } = entitlements.modules

    if (pipelinesEnabled) {
      await ensureInboundDeal(supabaseAdmin(), {
        accountId,
        ownerUserId: configOwnerUserId,
        contactId: contactRecord.id,
        contactName: contactRecord.name,
        contactWaUsername: contactRecord.wa_username,
        contactPhone: contactRecord.phone,
        conversationId: conversation.id,
        conversationKind: identity.isGroup ? 'group' : 'direct',
        isBackfill: backfill,
      })
    }

    if (!flowsEnabled && !automationsEnabled && !aiEnabled) {
      return
    }

    const isFirstInboundMessage = await claimFirstInboundMessage(
      supabaseAdmin(),
      conversation,
      receivedAt
    )

    const flowResult = flowsEnabled
      ? await dispatchInboundToFlows({
          accountId,
          userId: configOwnerUserId,
          contactId: contactRecord.id,
          conversationId: conversation.id,
          message:
            interactiveReplyId
              ? {
                  kind: 'interactive_reply',
                  reply_id: interactiveReplyId,
                  reply_title: contentText ?? '',
                  meta_message_id: message.id,
                }
              : {
                  kind: 'text',
                  text: contentText ?? message.text?.body ?? '',
                  meta_message_id: message.id,
                },
          isFirstInboundMessage,
        })
      : { consumed: false }
    const flowConsumed = flowResult.consumed

    const inboundText = contentText ?? message.text?.body ?? ''

    const automationConsumed =
      flowConsumed || !automationsEnabled
        ? false
        : await resumeAwaitingReply({
            accountId,
            contactId: contactRecord.id,
            context: {
              message_text: inboundText,
              conversation_id: conversation.id,
              interactive_reply_id: interactiveReplyId ?? undefined,
            },
          })
    const contentConsumed = flowConsumed || automationConsumed

    if (automationsEnabled) {
      const automationTriggers: (
        | 'new_contact_created'
        | 'first_inbound_message'
        | 'new_message_received'
        | 'keyword_match'
        | 'interactive_reply'
      )[] = []
      if (!contentConsumed) {
        automationTriggers.push('new_message_received', 'keyword_match')
        if (interactiveReplyId) {
          automationTriggers.push('interactive_reply')
        }
      }
      if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
      if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')

      await Promise.all(
        automationTriggers.map((triggerType) =>
          runAutomationsForTrigger({
            accountId,
            triggerType,
            contactId: contactRecord.id,
            context: {
              message_text: inboundText,
              conversation_id: conversation.id,
              interactive_reply_id: interactiveReplyId ?? undefined,
            },
          }).catch((err) => console.error('[automations] dispatch failed:', err))
        )
      )
    }

    if (aiEnabled && !contentConsumed && !interactiveReplyId && inboundText.trim()) {
      const handledByOrchestrator = await dispatchInboundToAiOrchestrator({
        accountId,
        conversationId: conversation.id,
        contactId: contactRecord.id,
        configOwnerUserId,
        inboundMessageId: message.id,
      })
      if (!handledByOrchestrator) {
        await dispatchInboundToAiReply({
          accountId,
          conversationId: conversation.id,
          contactId: contactRecord.id,
          configOwnerUserId,
          inboundMessageId: message.id,
        })
      }
    }
  })()

  postInsertTasks.push(botPipelineTask)

  await Promise.allSettled(postInsertTasks)

  logWebhookPerf({
    messageId: message.id,
    contentType,
    senderType,
    waTimestampSec: Number.parseInt(message.timestamp, 10),
    wahaReceivedAtMs,
    webhookStartedAtMs,
    insertedAtMs,
    pushMs,
    mirrorBgMs,
  })
}

interface DeferredMediaMirror {
  mediaId: string
  fileName?: string | null
  messageTimestamp: string
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string,
  // Tenancy + opt-out for the media mirror. Null disables mirroring
  // entirely, which is what the account-level toggle does.
  mirror: { accountId: string } | null
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
  /** Preenchido em modo WAHA para espelhar a mídia em background após o INSERT. */
  deferredMirror: DeferredMediaMirror | null
}> {
  let deferredMirror: DeferredMediaMirror | null = null

  const verifyAndBuildUrl = async (
    mediaId: string,
    fileName?: string | null
  ): Promise<string | null> => {
    // Em modo WAHA, o proxy `/api/whatsapp/media/<id>` já funciona e faz
    // streaming imediatamente. Espelhar para o Supabase Storage ANTES do
    // INSERT travava a chegada da foto/áudio/vídeo em 2–20s. Adiamos o
    // espelhamento para rodar logo após o INSERT no mesmo `after()`.
    if (isWahaMediaId(mediaId) || astraMediaReference(mediaId)) {
      if (mirror) {
        deferredMirror = {
          mediaId,
          fileName,
          messageTimestamp: message.timestamp,
        }
      }
      return `/api/whatsapp/media/${mediaId}`
    }

    try {
      const info = await getMediaUrl({ mediaId, accessToken })

      if (mirror) {
        const mirrored = await mirrorInboundMedia({
          storage: supabaseAdmin().storage,
          accountId: mirror.accountId,
          mediaId,
          downloadUrl: info.url,
          accessToken,
          mimeType: info.mimeType,
          fileSize: info.fileSize,
          fileName,
          messageTimestamp: message.timestamp,
        })
        if (mirrored) return mirrored
      }

      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
    deferredMirror: null as DeferredMediaMirror | null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        const mediaUrl = await verifyAndBuildUrl(message.image.id)
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl,
          mediaType: message.image.mime_type,
          deferredMirror,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        const mediaUrl = await verifyAndBuildUrl(message.video.id)
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl,
          mediaType: message.video.mime_type,
          deferredMirror,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        const mediaUrl = await verifyAndBuildUrl(
          message.document.id,
          message.document.filename
        )
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          mediaUrl,
          mediaType: message.document.mime_type,
          deferredMirror,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        const mediaUrl = await verifyAndBuildUrl(message.audio.id)
        return {
          ...empty,
          mediaUrl,
          mediaType: message.audio.mime_type,
          deferredMirror,
        }
      }
      return empty

    case 'sticker':
      if (message.sticker?.id) {
        const mediaUrl = await verifyAndBuildUrl(message.sticker.id)
        return {
          ...empty,
          mediaUrl,
          mediaType: message.sticker.mime_type,
          deferredMirror,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'button': {
      // Quick-reply tap on a TEMPLATE message. Meta delivers these under
      // their own `button` envelope rather than `interactive` above, so
      // without this case they fell through to `default` and landed in
      // the inbox as "[Unsupported message type: button]" with a null
      // interactiveReplyId — which also meant the Flows engine and the
      // `interactive_reply` automation trigger never saw the tap, so
      // nothing chained off a broadcast reply (issue #478).
      //
      // `payload` is the stable value (the analogue of
      // `button_reply.id`); `text` is the visible label. Prefer the
      // payload for routing and the label for display, each falling
      // back to the other since a template may carry only one.
      const payload = message.button?.payload || null
      const label = message.button?.text || null
      return {
        ...empty,
        contentText: label || payload,
        interactiveReplyId: payload || label,
      }
    }

    default:
      return {
        ...empty,
        contentText: `[Unsupported message type: ${message.type}]`,
      }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ContactRow = any

interface ContactOutcome {
  contact: ContactRow
  /** True when this call created the row; drives new_contact_created
   *  automation dispatch in processMessage. */
  wasCreated: boolean
}

/**
 * Look a contact up by BSUID. Exact match on the column backing
 * migration 040's unique index — no fuzzy matching, because a BSUID is
 * an opaque identifier with exactly one correct spelling.
 */
/**
 * Contacto de grupo pela chave `group:<jid>`, com igualdade EXATA.
 *
 * Deliberadamente não usa `findExistingContact`: aquele compara por
 * `phone_normalized` (só dígitos), e a chave de um grupo normaliza para
 * exatamente os mesmos dígitos que um contato legado cujo `phone` fosse o
 * JID do grupo já sem prefixo. Essa colisão anexou uma mensagem de grupo a
 * um contato de pessoa. Aqui a comparação é na string inteira, então grupo
 * só encontra grupo.
 */
async function findContactByGroupKey(
  accountId: string,
  groupKey: string
): Promise<ContactRow | null> {
  // `.maybeSingle()` NÃO pode ser usado aqui.
  //
  // Ele lança quando a consulta devolve mais de uma linha. Enquanto
  // existiram contatos duplicados de grupo (o bug que a migração 070
  // corrige), a busca ERRAVA, esta função devolvia null, e o webhook
  // concluía "não existe" e inseria mais um — um contato novo por
  // mensagem. O erro era engolido pelo `catch` abaixo e só aparecia no
  // log, então o ciclo se alimentava sozinho.
  //
  // Com `.order().limit(1)` a consulta sempre devolve no máximo uma linha
  // e nunca falha por ambiguidade, mesmo que duplicatas voltem a existir.
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('phone', groupKey)
    .order('created_at', { ascending: true })
    .limit(1)

  if (error) {
    console.error('[webhook] group contact lookup failed:', error.message)
    return null
  }
  const rows = (data ?? []) as ContactRow[]
  return rows[0] ?? null
}

async function findContactByWaUserId(
  accountId: string,
  waUserId: string
): Promise<ContactRow | null> {
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('wa_user_id', waUserId)
    .maybeSingle()

  if (error) {
    console.error('[webhook] BSUID contact lookup failed:', error.message)
    return null
  }
  return data ?? null
}

/**
 * Fields worth writing back onto a contact we just matched, given what
 * this delivery told us. Returns null when nothing changed, so the
 * common case costs no UPDATE.
 *
 * The BSUID backfill is the important one: it stamps the id onto a
 * contact we have only ever known by phone, so the NEXT message from
 * that person — which may well arrive with no phone number at all —
 * still resolves to this same row instead of forking a new one.
 * Likewise a phone backfill upgrades a BSUID-only contact the moment
 * Meta discloses the number, making them reachable by every existing
 * phone-based code path.
 */
function contactIdentityPatch(
  existing: ContactRow,
  identity: WaIdentity
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}

  // Only ever from a label Meta actually supplied. `identityDisplayName`
  // falls back to the phone number / BSUID, which is the right choice
  // for a brand-new row but would clobber an agent's hand-edited name
  // on every inbound message from a contact with no WhatsApp profile
  // name.
  const name = identity.name || identity.waUsername
  if (name && name !== existing.name) patch.name = name

  if (identity.waUserId && identity.waUserId !== existing.wa_user_id) {
    patch.wa_user_id = identity.waUserId
  }
  if (
    identity.waParentUserId &&
    identity.waParentUserId !== existing.wa_parent_user_id
  ) {
    patch.wa_parent_user_id = identity.waParentUserId
  }
  if (identity.waUsername && identity.waUsername !== existing.wa_username) {
    patch.wa_username = identity.waUsername
  }
  // Only ever fills a blank. An existing number is left alone — the
  // send path's variant retry already owns correcting it, and Meta's
  // formatting differences are not a reason to rewrite it.
  if (identity.phone && !normalizePhone(existing.phone ?? '')) {
    patch.phone = identity.phone
  }

  return Object.keys(patch).length > 0 ? patch : null
}

async function findOrCreateContact(
  accountId: string,
  configOwnerUserId: string,
  identity: WaIdentity,
  backgroundTasks?: Promise<unknown>[],
): Promise<ContactOutcome | null> {
  // BSUID first when we have one. It's stable per (user, business
  // portfolio) and, unlike the phone number, Meta will keep sending it
  // — so it's the key that survives a customer adopting a username.
  let existingContact: ContactRow | null = identity.waUserId
    ? await findContactByWaUserId(accountId, identity.waUserId)
    : null

  // Fall back to the phone. The same helper backs the manual contact form
  // and CSV import, so all three paths agree on what "same number"
  // means (issue #212).
  //
  // EXCEÇÃO: grupo. `findExistingContact` compara `phone_normalized`, que é
  // "só os dígitos". A chave `group:<jid>` e um contato legado cujo telefone
  // seja os dígitos do JID normalizam para o MESMO valor — foi assim que uma
  // mensagem de grupo foi anexada a um contato de pessoa criado antes desta
  // mudança. Grupo só casa com grupo.
  if (!existingContact && identity.phone) {
    existingContact = identity.isGroup
      ? await findContactByGroupKey(accountId, identity.phone)
      : await findExistingContact(
          supabaseAdmin(),
          accountId,
          identity.phone,
        )
  }

  if (existingContact) {
    const patch = contactIdentityPatch(existingContact, identity)
    if (patch) {
      const updateTask = Promise.resolve(
        supabaseAdmin()
          .from('contacts')
          .update({ ...patch, updated_at: new Date().toISOString() })
          .eq('id', existingContact.id)
          .select()
          .maybeSingle(),
      ).then(({ data: updated, error: updateError }: { data: ContactRow | null; error: { message?: string } | null }) => {
        if (updateError) {
          console.error(
            '[webhook] contact identity backfill failed:',
            updateError.message
          )
        }
        return updated
      })

      if (backgroundTasks) {
        // Não bloqueia o INSERT da mensagem esperando UPDATE cosmético de nome/handle.
        backgroundTasks.push(updateTask)
        existingContact = { ...existingContact, ...patch }
      } else {
        const updated = await updateTask
        if (updated) existingContact = updated
      }
    }
    return { contact: existingContact, wasCreated: false }
  }

  // Create new contact. account_id is the tenancy column;
  // user_id is the NOT NULL FK audit column (no inbound message
  // has a single "user who created" it — we attribute to the
  // WhatsApp config owner as a stable default).
  //
  // `phone` stays NOT NULL in the schema, so a BSUID-only sender is
  // stored with '' — which migration 022's partial unique index
  // tolerates, and migration 040's BSUID index is what keeps them
  // unique instead.
  const { data: newContact, error: createError } = await supabaseAdmin()
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      phone: identity.phone,
      name: identityDisplayName(identity),
      wa_user_id: identity.waUserId,
      wa_parent_user_id: identity.waParentUserId,
      wa_username: identity.waUsername,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery (or another path)
    // created this contact between our lookup and insert, and a unique
    // index (022's phone, or 040's BSUID) rejected the duplicate.
    // Re-resolve the existing row instead of dropping the message.
    if (isUniqueViolation(createError)) {
      const raced = identity.waUserId
        ? await findContactByWaUserId(accountId, identity.waUserId)
        : null
      if (raced) return { contact: raced, wasCreated: false }
      if (identity.phone) {
        const racedByPhone = await findExistingContact(
          supabaseAdmin(),
          accountId,
          identity.phone
        )
        if (racedByPhone) return { contact: racedByPhone, wasCreated: false }
      }
    }
    console.error('Error creating contact:', createError)
    return null
  }

  return { contact: newContact, wasCreated: true }
}

async function findOrCreateConversation(
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
  kind: 'direct' | 'group' = 'direct',
) {
  // Look for an existing conversation in this account, oldest-first.
  //
  // We deliberately do NOT use `.single()` here. `.single()` errors on
  // *both* 0 rows and ≥2 rows, and the old code treated any error as
  // "none found" and inserted a new row. So once two conversations
  // existed for a contact (from a race — Meta retries a delivery, or a
  // batch fans out to concurrent runs), every subsequent inbound
  // message errored on the lookup and created yet another conversation,
  // snowballing into a wall of duplicate chats (issue #363).
  //
  // Ordering oldest-first and taking one row makes the lookup resolve to
  // the same canonical survivor the dedup migration (036) keeps, so any
  // pre-existing duplicates converge instead of compounding.
  const { data: existingRows, error: findError } = await supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('created_at', { ascending: true })
    .limit(1)

  if (findError) {
    console.error('Error finding conversation:', findError)
    return null
  }

  if (existingRows && existingRows.length > 0) {
    return { conversation: existingRows[0], created: false }
  }

  // Create new conversation. Same tenancy + audit split as
  // findOrCreateContact above.
  //
  // `kind` distingue grupo de conversa individual (migração 063). Não é
  // derivado do telefone: o esquema exige `contacts.phone` para os dois,
  // e grupo usa a chave `group:<jid>`.
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      contact_id: contactId,
      kind,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery created the
    // conversation between our lookup and insert, and the unique index
    // (migration 036) rejected the duplicate. Re-resolve the winning
    // row instead of dropping the message — mirrors findOrCreateContact.
    if (isUniqueViolation(createError)) {
      const { data: raced } = await supabaseAdmin()
        .from('conversations')
        .select('*')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) {
        return { conversation: raced[0], created: false }
      }
    }
    console.error('Error creating conversation:', createError)
    return null
  }

  return { conversation: newConv, created: true }
}
