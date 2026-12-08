import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { AstraCallsError } from '@/adapto/whatsapp-gateways/astracalls'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { buildAstraClientId } from '@/adapto/whatsapp-calls/rules'
import {
  astraCallRequest,
  astraSessionPath,
  getCallForAccount,
  resolveAstraCallGateway,
  upsertCallState,
} from '@/adapto/whatsapp-calls/server'

export const dynamic = 'force-dynamic'

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`calls-accept:${userId}`, { limit: 30, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await context.params
    const { session } = await resolveAstraCallGateway(accountId)
    const call = await getCallForAccount(accountId, id)
    if (!call || call.astra_session_id !== session) {
      return NextResponse.json({ error: 'Chamada não encontrada.' }, { status: 404, headers: CALL_HEADERS })
    }
    if (call.status !== 'ringing' || ((call.handled_by_user_id || call.metadata?.claimed) && call.handled_by_user_id !== userId)) {
      return NextResponse.json(
        { error: 'Esta chamada não está mais disponível para atendimento.' },
        { status: 409, headers: CALL_HEADERS },
      )
    }

    const clientId = buildAstraClientId(accountId, userId)
    try {
      await astraCallRequest(
        'POST',
        `${astraSessionPath(session)}/calls/${encodeURIComponent(call.astra_call_id)}/accept`,
        { clientId, body: {}, timeoutMs: 15_000 },
      )
    } catch (err) {
      if (err instanceof AstraCallsError && err.status === 409) {
        return NextResponse.json(
          { error: 'Outro atendente já assumiu esta chamada.' },
          { status: 409, headers: CALL_HEADERS },
        )
      }
      throw err
    }

    const updated = await upsertCallState({
      accountId,
      astraSessionId: session,
      astraCallId: call.astra_call_id,
      direction: call.direction,
      callType: call.call_type,
      peerPhone: call.peer_phone,
      peerName: call.peer_name,
      contactId: call.contact_id,
      conversationId: call.conversation_id,
      status: 'active',
      handledByUserId: userId,
      answeredAt: new Date().toISOString(),
    })

    return NextResponse.json({ call: updated }, { headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
