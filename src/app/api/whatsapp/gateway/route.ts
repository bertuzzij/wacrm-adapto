import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { encrypt } from '@/lib/whatsapp/encryption'
import { isWahaMode, wahaGetSession } from '@/lib/whatsapp/waha'
import { astraConfigured, astraPhone, astraRequest, AstraCallsError, astraSessionPath } from '@/adapto/whatsapp-gateways/astracalls'
import { gatewayDb, getGatewayBinding } from '@/adapto/whatsapp-gateways/server'
import { astraSessionStatus, ensureAstraWebhook, provisionAstraSession } from '@/adapto/whatsapp-gateways/setup'
import { invalidateWhatsappConfigCache } from '@/adapto/webhook-perf/cache'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  try {
    const { accountId, userId, role, supabase } = await getCurrentAccount()
    const limit = checkRateLimit(`whatsapp-gateway-status:${userId}`, RATE_LIMITS.whatsappHealth)
    if (!limit.success) return rateLimitResponse(limit)
    const binding = await getGatewayBinding('account_id', accountId)
    const active = binding?.active_gateway ?? (isWahaMode() ? 'waha' : 'meta')
    const canManage = role === 'admin' || role === 'owner'
    const sessionId = binding?.astra_session_id
    const status = sessionId ? await astraSessionStatus(sessionId).catch(() => null) : null
    const { data, error } = await supabase.from('whatsapp_config')
      .select('phone_number_id').eq('account_id', accountId).maybeSingle()
    if (error) throw error
    return NextResponse.json({
      active, canManage,
      switchedAt: binding?.switched_at ?? null,
      available: { waha: isWahaMode(), astracalls: astraConfigured() },
      astra: {
        prepared: Boolean(sessionId),
        ready: status?.ready ?? false,
        phone: status?.phone ?? null,
        recording: status?.recording ?? false,
        linkedDevices: status?.linkedDevices ?? null,
        warnings: status?.warnings ?? [],
      },
      phone: data?.phone_number_id ?? null,
    }, { headers })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId, supabase } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-gateway-action:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const body = await request.json().catch(() => null)
    if (!body || (body.action !== 'pair' && body.action !== 'activate')) {
      return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 })
    }

    const { data: config, error } = await supabase.from('whatsapp_config')
      .select('phone_number_id').eq('account_id', accountId).maybeSingle()
    if (error) throw error

    if (body.action === 'pair') {
      if (!astraConfigured()) throw new AstraCallsError(503, 'AstraCalls indisponível nesta instalação.')
      const phone = astraPhone(typeof body.phone === 'string' ? body.phone.replace(/^\+/, '') : undefined)
      if (!phone) throw new AstraCallsError(400, 'Informe o número com DDI e DDD.')
      if (config && config.phone_number_id !== phone) {
        throw new AstraCallsError(409, 'Use o número de WhatsApp que já está vinculado a esta conta.')
      }
      const sid = await provisionAstraSession(accountId)
      const { code } = await astraRequest<{ code: string }>('POST', `${astraSessionPath(sid)}/pair-code`, { phone })
      return NextResponse.json({ code }, { headers })
    }

    const gateway = body.gateway
    if (gateway !== 'waha' && gateway !== 'astracalls') {
      return NextResponse.json({ error: 'Gateway inválido.' }, { status: 400 })
    }
    const binding = await getGatewayBinding('account_id', accountId)
    const sid = binding?.astra_session_id ?? null
    let phone: string | null
    if (gateway === 'astracalls') {
      if (!sid || !astraConfigured()) throw new AstraCallsError(409, 'Prepare a sessão do AstraCalls antes de ativar.')
      const status = await astraSessionStatus(sid)
      if (!status.ready) throw new AstraCallsError(409, 'Conclua o pareamento do AstraCalls antes de ativar.')
      phone = status.phone
    } else {
      if (!isWahaMode()) throw new AstraCallsError(503, 'WAHA indisponível nesta instalação.')
      const status = await wahaGetSession()
      if (status.status !== 'WORKING') throw new AstraCallsError(409, 'Conecte o WAHA antes de ativar.')
      phone = astraPhone(status.me?.id)
      // The legacy WAHA session is global. Only its existing owner may switch to it.
      if (!config) throw new AstraCallsError(409, 'Vincule o número a esta conta antes de ativar o WAHA.')
    }
    if (!phone || (config && config.phone_number_id !== phone)) {
      throw new AstraCallsError(409, 'O número pareado é diferente do número desta conta.')
    }
    if (gateway === 'astracalls' && sid) await ensureAstraWebhook(sid)
    const { data: applied, error: activateError } = await gatewayDb().rpc('activate_whatsapp_gateway', {
      p_account_id: accountId, p_user_id: userId, p_gateway: gateway, p_phone: phone,
      p_session_id: sid, p_encrypted_placeholder: encrypt('linked-device'),
    })
    if (activateError?.code === '23505' || (!activateError && !applied)) {
      throw new AstraCallsError(409, 'O número ou a sessão já pertence a outro vínculo.')
    }
    if (activateError) throw new Error('Falha ao ativar o gateway.')
    invalidateWhatsappConfigCache(phone)
    return NextResponse.json({ active: gateway }, { headers })
  } catch (error) {
    if (error instanceof AstraCallsError) {
      const status = error.status === 400 || error.status === 409 || error.status === 503 ? error.status : 502
      return NextResponse.json({ error: error.message }, { status, headers })
    }
    return toErrorResponse(error)
  }
}
