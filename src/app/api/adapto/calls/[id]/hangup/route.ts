import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { buildAstraClientId, isTerminalCallStatus, resolveEndedCallStatus } from '@/adapto/whatsapp-calls/rules'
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
    const { accountId, userId, role } = await requireRole('agent')
    const limit = checkRateLimit(`calls-hangup:${userId}`, { limit: 60, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await context.params
    const { session } = await resolveAstraCallGateway(accountId)
    const call = await getCallForAccount(accountId, id)
    if (!call || call.astra_session_id !== session) {
      return NextResponse.json({ error: 'Chamada não encontrada.' }, { status: 404, headers: CALL_HEADERS })
    }

    const isAdmin = role === 'admin' || role === 'owner'
    if (call.handled_by_user_id !== userId && !isAdmin) {
      return NextResponse.json(
        { error: 'Apenas o agente da chamada ou um administrador pode encerrá-la.' },
        { status: 403, headers: CALL_HEADERS },
      )
    }
    if (isTerminalCallStatus(call.status)) return NextResponse.json({ call }, { headers: CALL_HEADERS })

    const clientId = buildAstraClientId(accountId, userId)
    await astraCallRequest(
      'DELETE',
      `${astraSessionPath(session)}/calls/${encodeURIComponent(call.astra_call_id)}`,
      { clientId },
    )

    const finalStatus = resolveEndedCallStatus({
      currentStatus: call.status,
      direction: call.direction,
      answeredAt: call.answered_at,
      reason: 'hangup_by_agent',
    })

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
      status: finalStatus,
      endedAt: new Date().toISOString(),
      endReason: 'hangup_by_agent',
    })

    return NextResponse.json({ call: updated }, { headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
