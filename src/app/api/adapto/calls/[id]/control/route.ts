import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { buildAstraClientId, isLiveCallStatus } from '@/adapto/whatsapp-calls/rules'
import {
  astraCallRequest,
  astraSessionPath,
  getCallForAccount,
  resolveAstraCallGateway,
  upsertCallState,
} from '@/adapto/whatsapp-calls/server'

export const dynamic = 'force-dynamic'

const VIDEO_ACTIONS = new Set(['request', 'accept', 'reject', 'stop'])

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`calls-control:${userId}`, { limit: 120, windowMs: 60_000 })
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

    const body = (await request.json().catch(() => null)) as {
      action?: string
      muted?: boolean
      moh?: boolean
      level?: number
      silenced?: boolean
      videoAction?: string
    } | null

    const action = body?.action
    if (!action) {
      return NextResponse.json({ error: 'Ação obrigatória.' }, { status: 400, headers: CALL_HEADERS })
    }

    if (call.handled_by_user_id !== userId) {
      return NextResponse.json(
        { error: 'Esta chamada está em atendimento por outro agente.' },
        { status: 403, headers: CALL_HEADERS },
      )
    }

    const clientId = buildAstraClientId(accountId, userId)
    const base = `${astraSessionPath(session)}/calls/${encodeURIComponent(call.astra_call_id)}`

    if (action === 'mute') {
      await astraCallRequest('POST', `${base}/mute`, {
        clientId,
        body: { muted: Boolean(body?.muted) },
      })
      return NextResponse.json({ ok: true, muted: Boolean(body?.muted) }, { headers: CALL_HEADERS })
    }

    if (action === 'hold') {
      await astraCallRequest('POST', `${base}/hold`, {
        clientId,
        body: { moh: body?.moh !== false },
      })
      const updated = await upsertCallState({
        accountId,
        astraSessionId: session,
        astraCallId: call.astra_call_id,
        direction: call.direction,
        callType: call.call_type,
        peerPhone: call.peer_phone,
        peerName: call.peer_name,
        status: 'on_hold',
      })
      return NextResponse.json({ ok: true, call: updated }, { headers: CALL_HEADERS })
    }

    if (action === 'resume') {
      await astraCallRequest('POST', `${base}/resume`, { clientId, body: {} })
      const updated = await upsertCallState({
        accountId,
        astraSessionId: session,
        astraCallId: call.astra_call_id,
        direction: call.direction,
        callType: call.call_type,
        peerPhone: call.peer_phone,
        peerName: call.peer_name,
        status: 'active',
      })
      return NextResponse.json({ ok: true, call: updated }, { headers: CALL_HEADERS })
    }

    if (action === 'volume') {
      const raw = typeof body?.level === 'number' ? body.level : 1
      const level = Math.min(Math.max(raw, 0), 2)
      await astraCallRequest('POST', `${base}/volume`, { clientId, body: { level } })
      return NextResponse.json({ ok: true, level }, { headers: CALL_HEADERS })
    }

    if (action === 'silence') {
      const silenced = body?.silenced !== false
      await astraCallRequest('POST', `${base}/silence`, { clientId, body: { silenced } })
      return NextResponse.json({ ok: true, silenced }, { headers: CALL_HEADERS })
    }

    if (action === 'video') {
      const videoAction = typeof body?.videoAction === 'string' ? body.videoAction : ''
      if (!VIDEO_ACTIONS.has(videoAction)) {
        return NextResponse.json({ error: 'Ação de vídeo inválida.' }, { status: 400, headers: CALL_HEADERS })
      }
      await astraCallRequest('POST', `${base}/video/${videoAction}`, { clientId, body: {} })
      return NextResponse.json({ ok: true, videoAction }, { headers: CALL_HEADERS })
    }

    return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400, headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
