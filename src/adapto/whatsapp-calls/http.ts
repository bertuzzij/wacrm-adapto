import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { AstraCallsError } from '@/adapto/whatsapp-gateways/astracalls'

export const CALL_HEADERS = { 'Cache-Control': 'private, no-store' } as const

export function toCallErrorResponse(error: unknown): NextResponse {
  if (error instanceof AstraCallsError) {
    const allowed = [400, 403, 404, 409, 429, 503]
    const status = allowed.includes(error.status) ? error.status : 502
    return NextResponse.json({ error: error.message }, { status, headers: CALL_HEADERS })
  }
  const res = toErrorResponse(error)
  res.headers.set('Cache-Control', 'private, no-store')
  return res
}
