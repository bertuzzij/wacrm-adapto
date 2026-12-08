import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { AstraCallsError } from '@/adapto/whatsapp-gateways/astracalls'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { buildAstraClientId, isLiveCallStatus } from '@/adapto/whatsapp-calls/rules'
import {
  astraCallRequest,
  astraSessionPath,
  getCallForAccount,
  resolveAstraCallGateway,
} from '@/adapto/whatsapp-calls/server'

export const dynamic = 'force-dynamic'

const MAX_SDP_BYTES = 65_536

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`calls-webrtc:${userId}`, { limit: 60, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await context.params
    const { session } = await resolveAstraCallGateway(accountId)
    const call = await getCallForAccount(accountId, id)
    if (!call || call.astra_session_id !== session) {
      return NextResponse.json({ error: 'Chamada não encontrada.' }, { status: 404, headers: CALL_HEADERS })
    }
    if (!isLiveCallStatus(call.status)) {
      return NextResponse.json({ error: 'Esta chamada já foi encerrada.' }, { status: 409, headers: CALL_HEADERS })
    }
    if (call.handled_by_user_id !== userId || call.status === 'ringing') {
      return NextResponse.json(
        { error: 'Esta chamada está em atendimento por outro agente.' },
        { status: 403, headers: CALL_HEADERS },
      )
    }

    const body = (await request.json().catch(() => null)) as {
      sdp_offer?: string
      reloadSafe?: boolean
      graceSeconds?: number
    } | null

    const sdpOffer = typeof body?.sdp_offer === 'string' ? body.sdp_offer : ''
    if (!sdpOffer || sdpOffer.length > MAX_SDP_BYTES || !sdpOffer.includes('v=0')) {
      return NextResponse.json({ error: 'SDP offer inválido.' }, { status: 400, headers: CALL_HEADERS })
    }

    const graceRaw = typeof body?.graceSeconds === 'number' ? body.graceSeconds : 60
    const graceSeconds = Math.min(Math.max(Math.round(graceRaw), 15), 300)
    const clientId = buildAstraClientId(accountId, userId)

    const res = await astraCallRequest<{ sdp_answer?: string }>(
      'POST',
      `${astraSessionPath(session)}/calls/${encodeURIComponent(call.astra_call_id)}/webrtc`,
      {
        clientId,
        body: {
          sdp_offer: sdpOffer,
          reloadSafe: body?.reloadSafe ?? true,
          graceSeconds,
        },
        timeoutMs: 15_000,
      },
    )

    if (!res?.sdp_answer) {
      throw new AstraCallsError(502, 'O AstraCalls não devolveu a resposta SDP (WebRTC).')
    }

    return NextResponse.json({ sdp_answer: res.sdp_answer }, { headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
