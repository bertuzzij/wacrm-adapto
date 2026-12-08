// ============================================================
// POST /api/adapto/conversations/[id]/resync
//
// Busca as últimas mensagens da conversa diretamente no WAHA e reprocessa
// apenas as que estiverem faltando no banco (de forma síncrona, idempotente
// e em modo backfill — sem disparar automações, IA ou Push).
// ============================================================

import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import {
  wahaListChatMessages,
  wahaSession,
} from '@/lib/whatsapp/waha'
import { POST as wahaWebhookPost } from '@/app/api/whatsapp/waha-webhook/route'
import { astraBareMessageId, astraRecipient, astraRequest, astraSessionPath } from '@/adapto/whatsapp-gateways/astracalls'
import { getWhatsAppGateway } from '@/adapto/whatsapp-gateways/server'
import { processAstraEvent } from '@/adapto/whatsapp-gateways/events'
import {
  resolveWahaChatIdForContact,
  runConversationResync,
} from '@/adapto/inbox/resync'

const RESYNC_RATE_LIMIT = { limit: 15, windowMs: 60_000 }

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('agent')
    const gateway = await getWhatsAppGateway(ctx.accountId)
    if (gateway.kind === 'meta') {
      return NextResponse.json(
        { error: 'Reprocessamento direto do WhatsApp está disponível apenas no modo WAHA.' },
        { status: 400 },
      )
    }

    const limitCheck = checkRateLimit(`resync:${ctx.userId}`, RESYNC_RATE_LIMIT)
    if (!limitCheck.success) {
      return rateLimitResponse(limitCheck)
    }

    const { id: conversationId } = await context.params
    const body = (await request.json().catch(() => ({}))) as { limit?: number }
    const fetchLimit = Math.min(Math.max(Number(body.limit) || 30, 1), 50)

    const { data: conv, error: convErr } = await ctx.supabase
      .from('conversations')
      .select('id, contact:contacts(phone)')
      .eq('id', conversationId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (convErr || !conv) {
      return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 })
    }

    const contactRow = Array.isArray(conv.contact) ? conv.contact[0] : conv.contact
    const chatId = resolveWahaChatIdForContact(
      (contactRow as { phone?: string | null } | null)?.phone,
    )
    if (!chatId) {
      return NextResponse.json(
        { error: 'Este contato não possui um número de WhatsApp válido para sincronizar.' },
        { status: 400 },
      )
    }
    if (gateway.kind === 'astracalls') {
      const session = gateway.session
      const path = `${astraSessionPath(session)}/chats/${encodeURIComponent(astraRecipient(chatId))}/messages?raw=true&limit=${Math.floor(fetchLimit)}`
      const rows = await astraRequest<Array<Record<string, unknown> & { id: string; timestamp: number }>>('GET', path)
      const ids = rows.map(({ id }) => astraBareMessageId(id))
      if (!ids.length) return NextResponse.json({ checked: 0, recovered: 0, skipped: 0, failed: 0 })
      // New linked-device messages use the bare ID. Scan legacy rows as well
      // because their IDs may contain the old WAHA chat and sender segments.
      const { data: existingRows, error } = await ctx.supabase.from('messages')
        .select('message_id').eq('conversation_id', conversationId).not('message_id', 'is', null)
        .order('created_at', { ascending: false }).limit(300)
      if (error) throw error
      const existing = new Set((existingRows ?? []).map(({ message_id }) => astraBareMessageId(message_id)))
      let recovered = 0
      let failed = 0
      let skipped = 0
      for (const row of rows.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))) {
        const id = astraBareMessageId(row.id)
        if (!id || existing.has(id)) {
          skipped++
          continue
        }
        try {
          const rawTs = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp)
            ? (row.timestamp > 1e12 ? row.timestamp : row.timestamp * 1000)
            : Date.now()
          await processAstraEvent({
            type: 'message', timestamp: new Date(rawTs).toISOString(),
            data: {
              ...row,
              id,
              chat: astraRecipient(chatId),
              text: row.text ?? row.body,
              edited: false,
              timestamp: rawTs,
              session,
            },
          }, { account_id: ctx.accountId, active_gateway: 'astracalls', astra_session_id: session }, id, true)
          existing.add(id)
          recovered++
        } catch {
          failed++
        }
      }
      return NextResponse.json({ checked: rows.length, recovered, skipped, failed })
    }

    const { data: cfg } = await ctx.supabase
      .from('whatsapp_config')
      .select('phone_number_id')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    const myPhone = (cfg as { phone_number_id?: string | null } | null)?.phone_number_id?.trim()
    const webhookSecret = process.env.WAHA_WEBHOOK_SECRET?.trim()
    if (!myPhone || !webhookSecret) {
      return NextResponse.json(
        { error: 'Configuração WAHA incompleta no servidor.' },
        { status: 500 },
      )
    }

    const [wahaMessages, existingRes] = await Promise.all([
      wahaListChatMessages(chatId, fetchLimit),
      ctx.supabase
        .from('messages')
        .select('message_id')
        .eq('conversation_id', conversationId)
        .not('message_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(300),
    ])

    const existingIds = new Set<string>(
      ((existingRes.data ?? []) as Array<{ message_id: string | null }>)
        .map((r) => r.message_id)
        .filter((v): v is string => typeof v === 'string' && v.length > 0),
    )

    const result = await runConversationResync({
      wahaMessages,
      existingMessageIds: existingIds,
      session: wahaSession(),
      myPhone,
      chatId,
      ingest: async (envelope) => {
        const req = new Request(new URL('/api/whatsapp/waha-webhook', request.url), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-webhook-token': webhookSecret,
            'x-adapto-sync-reprocess': '1',
            'x-adapto-backfill': '1',
          },
          body: JSON.stringify(envelope),
        })
        const res = await wahaWebhookPost(req)
        if (!res.ok) return false
        const json = (await res.json().catch(() => ({}))) as { status?: string }
        return (
          json.status !== 'error_logged' &&
          json.status !== 'reprocess_failed' &&
          json.status !== 'processing_failed'
        )
      },
    })

    return NextResponse.json(result)
  } catch (err) {
    return toErrorResponse(err)
  }
}
