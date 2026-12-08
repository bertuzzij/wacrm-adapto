import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { gatewayDb } from '@/adapto/whatsapp-gateways/server'
import { CALL_HEADERS, toCallErrorResponse } from '@/adapto/whatsapp-calls/http'
import { CALL_RECORDINGS_BUCKET, getCallForAccount } from '@/adapto/whatsapp-calls/server'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`calls-recording:${userId}`, { limit: 60, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await context.params
    const call = await getCallForAccount(accountId, id)
    if (!call || !call.recording_storage_path) {
      return NextResponse.json({ error: 'Gravação não encontrada.' }, { status: 404, headers: CALL_HEADERS })
    }

    // Defesa em profundidade: garante que o caminho pertence ao prefixo da conta
    if (!call.recording_storage_path.startsWith(`account-${accountId}/`)) {
      return NextResponse.json({ error: 'Gravação indisponível para esta conta.' }, { status: 403, headers: CALL_HEADERS })
    }

    const { data, error } = await gatewayDb().storage
      .from(CALL_RECORDINGS_BUCKET)
      .createSignedUrl(call.recording_storage_path, 900)

    if (error || !data?.signedUrl) {
      return NextResponse.json({ error: 'Não foi possível gerar link da gravação.' }, { status: 502, headers: CALL_HEADERS })
    }

    return NextResponse.json(
      {
        url: data.signedUrl,
        mimeType: call.recording_mime_type ?? 'audio/mpeg',
        durationSeconds: call.recording_duration_seconds ?? call.duration_seconds,
      },
      { headers: CALL_HEADERS },
    )
  } catch (error) {
    return toCallErrorResponse(error)
  }
}
