import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { AstraCallsError } from '@/adapto/whatsapp-gateways/astracalls'
import { startAstraCallsBridge } from '@/adapto/whatsapp-calls/bridge'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { buildAstraClientId, isUuid } from '@/adapto/whatsapp-calls/rules'
import {
  astraCallRequest,
  astraSessionPath,
  formatDialPhone,
  resolveAstraCallGateway,
  upsertCallState,
} from '@/adapto/whatsapp-calls/server'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const { accountId, userId, supabase } = await requireRole('agent')
    const limit = checkRateLimit(`calls-start:${userId}`, { limit: 20, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    startAstraCallsBridge()
    const { session } = await resolveAstraCallGateway(accountId)

    const body = (await request.json().catch(() => null)) as {
      phone?: string
      conversationId?: string
      contactId?: string
      video?: boolean
    } | null

    if (!body) {
      return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400, headers: CALL_HEADERS })
    }

    const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() || null : null
    let contactId = typeof body.contactId === 'string' ? body.contactId.trim() || null : null
    let peerName: string | null = null
    let rawPhone = typeof body.phone === 'string' ? body.phone.trim() : ''

    if (conversationId && !isUuid(conversationId)) {
      return NextResponse.json({ error: 'conversationId inválido.' }, { status: 400, headers: CALL_HEADERS })
    }
    if (contactId && !isUuid(contactId)) {
      return NextResponse.json({ error: 'contactId inválido.' }, { status: 400, headers: CALL_HEADERS })
    }

    if (conversationId) {
      const { data: conv, error: convErr } = await supabase
        .from('conversations')
        .select('id, kind, contact_id, contact:contacts(id, name, phone)')
        .eq('id', conversationId)
        .eq('account_id', accountId)
        .maybeSingle()
      if (convErr) throw convErr
      if (!conv) {
        return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404, headers: CALL_HEADERS })
      }
      if (conv.kind === 'group') {
        return NextResponse.json(
          { error: 'Ligações diretas estão disponíveis apenas para conversas 1:1.' },
          { status: 400, headers: CALL_HEADERS },
        )
      }
      const rawContact = (conv as { contact?: { id?: string; name?: string | null; phone?: string | null } | Array<{ id?: string; name?: string | null; phone?: string | null }> | null }).contact
      const contact = Array.isArray(rawContact) ? rawContact[0] : rawContact
      contactId = contact?.id ?? (conv.contact_id as string | null) ?? null
      peerName = contact?.name ?? null
      rawPhone = contact?.phone ?? ''
    } else if (contactId) {
      const { data: contact, error: contactErr } = await supabase
        .from('contacts')
        .select('id, name, phone')
        .eq('id', contactId)
        .eq('account_id', accountId)
        .maybeSingle()
      if (contactErr) throw contactErr
      if (!contact) {
        return NextResponse.json({ error: 'Contato não encontrado.' }, { status: 404, headers: CALL_HEADERS })
      }
      peerName = (contact.name as string | null) ?? null
      rawPhone = contact.phone ?? ''
    }

    const phone = formatDialPhone(rawPhone)
    if (!phone) {
      return NextResponse.json(
        { error: 'Número de telefone inválido para ligação (use DDI + DDD + número).' },
        { status: 400, headers: CALL_HEADERS },
      )
    }

    const video = body.video === true
    const clientId = buildAstraClientId(accountId, userId)
    const response = await astraCallRequest<{ call?: { callId?: string } }>(
      'POST',
      `${astraSessionPath(session)}/calls`,
      {
        clientId,
        body: {
          phone,
          video,
        },
        timeoutMs: 15_000,
      },
    )

    const astraCallId = response?.call?.callId?.trim()
    if (!astraCallId) {
      throw new AstraCallsError(502, 'O AstraCalls não retornou o identificador da chamada.')
    }

    const call = await upsertCallState({
      accountId,
      astraSessionId: session,
      astraCallId,
      direction: 'outbound',
      callType: video ? 'video' : 'voice',
      peerPhone: phone,
      peerName,
      contactId,
      conversationId,
      status: 'dialing',
      handledByUserId: userId,
    })

    return NextResponse.json({ call }, { status: 201, headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
