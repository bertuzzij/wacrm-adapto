import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { astraConfigured } from '@/adapto/whatsapp-gateways/astracalls'
import { getGatewayBinding } from '@/adapto/whatsapp-gateways/server'
import { startAstraCallsBridge } from '@/adapto/whatsapp-calls/bridge'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { isUuid, LIVE_CALL_STATUSES } from '@/adapto/whatsapp-calls/rules'
import type { WhatsAppCallRecord } from '@/adapto/whatsapp-calls/types'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const { accountId, userId, supabase } = await getCurrentAccount()
    const limit = checkRateLimit(`calls-list:${userId}`, { limit: 120, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    startAstraCallsBridge()

    const url = new URL(request.url)
    const conversationId = url.searchParams.get('conversationId')?.trim() || null
    const contactId = url.searchParams.get('contactId')?.trim() || null
    const statusParam = url.searchParams.get('status')?.trim() || 'all'
    const rawLimit = Number(url.searchParams.get('limit') ?? '50')
    const maxRows = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 100) : 50

    if (conversationId && !isUuid(conversationId)) {
      return NextResponse.json({ error: 'conversationId inválido.' }, { status: 400, headers: CALL_HEADERS })
    }
    if (contactId && !isUuid(contactId)) {
      return NextResponse.json({ error: 'contactId inválido.' }, { status: 400, headers: CALL_HEADERS })
    }

    const binding = await getGatewayBinding('account_id', accountId)
    const activeGateway = binding?.active_gateway ?? 'waha'
    const callsEnabled = Boolean(
      astraConfigured() && activeGateway === 'astracalls' && binding?.astra_session_id,
    )

    let query = supabase
      .from('adapto_whatsapp_calls')
      .select('*')
      .eq('account_id', accountId)
      .order('started_at', { ascending: false })
      .limit(maxRows)

    if (conversationId) query = query.eq('conversation_id', conversationId)
    if (contactId) query = query.eq('contact_id', contactId)
    if (statusParam === 'live') {
      query = query.in('status', [...LIVE_CALL_STATUSES])
    }

    const { data, error } = await query
    if (error) throw error

    return NextResponse.json(
      {
        calls: (data as WhatsAppCallRecord[] | null) ?? [],
        activeGateway,
        callsEnabled,
      },
      { headers: CALL_HEADERS },
    )
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
