import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import {
  getAstraRecordingEnabled,
  requireProtectedRecordingSource,
  resolveAstraCallGateway,
  setAstraRecordingEnabled,
} from '@/adapto/whatsapp-calls/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const { accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`calls-rec-cfg-get:${userId}`, { limit: 60, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { session } = await resolveAstraCallGateway(accountId)
    const enabled = await getAstraRecordingEnabled(session)
    return NextResponse.json({ enabled }, { headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}

export async function PUT(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`calls-rec-cfg-put:${userId}`, { limit: 20, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { session } = await resolveAstraCallGateway(accountId)
    const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null
    if (!body || typeof body.enabled !== 'boolean') {
      return NextResponse.json({ error: 'Informe enabled (boolean).' }, { status: 400, headers: CALL_HEADERS })
    }

    if (body.enabled) await requireProtectedRecordingSource()
    const enabled = await setAstraRecordingEnabled(session, body.enabled)
    return NextResponse.json({ enabled }, { headers: CALL_HEADERS })
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
