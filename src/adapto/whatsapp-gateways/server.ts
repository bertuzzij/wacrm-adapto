import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { isWahaMode } from '@/lib/whatsapp/waha'

export interface GatewayBinding {
  account_id: string
  active_gateway: 'waha' | 'astracalls' | null
  astra_session_id: string | null
  switched_at?: string | null
}

export type WhatsAppGateway =
  | { kind: 'astracalls'; session: string }
  | { kind: 'waha' | 'meta' }

let client: SupabaseClient | undefined

export function gatewayDb(): SupabaseClient {
  return client ??= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
}

export async function getGatewayBinding(key: 'account_id' | 'astra_session_id', value: string): Promise<GatewayBinding | null> {
  const { data, error } = await gatewayDb().from('whatsapp_gateways')
    .select('account_id, active_gateway, astra_session_id, switched_at').eq(key, value).maybeSingle()
  if (error) throw new Error('Falha ao consultar o vínculo de WhatsApp.')
  return data as GatewayBinding | null
}

export async function getWhatsAppGateway(accountId?: string): Promise<WhatsAppGateway> {
  // Callers without an account only use the legacy integration.
  const binding = accountId && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? await getGatewayBinding('account_id', accountId) : null
  if (binding?.active_gateway === 'astracalls') {
    if (!binding.astra_session_id) throw new Error('Vínculo do AstraCalls sem sessão.')
    return { kind: 'astracalls', session: binding.astra_session_id }
  }
  return { kind: binding?.active_gateway === 'waha' || isWahaMode() ? 'waha' : 'meta' }
}

/**
 * Garante que uma conta realmente opera a sessão global WAHA (e não pertence a
 * outra conta dona do número conectado no WAHA). Evita vazamento de status/QR e
 * impede que uma conta no AstraCalls derrube/deslogue a sessão WAHA de outra conta.
 */
export async function checkWahaSessionAccess(
  accountId: string,
  sessionMeId?: string | null,
): Promise<{ allowed: true } | { allowed: false; reason: 'other_gateway' | 'other_owner'; activeGateway: 'astracalls' | 'meta' | 'waha' }> {
  const gateway = await getWhatsAppGateway(accountId)
  if (gateway.kind !== 'waha') {
    return { allowed: false, reason: 'other_gateway', activeGateway: gateway.kind }
  }
  const sessionDigits = sessionMeId ? sessionMeId.split('@')[0].split(':')[0].replace(/\D/g, '') : ''
  if (sessionDigits.length >= 8 && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const db = gatewayDb()
    const [ownCfg, ownerCfg] = await Promise.all([
      db.from('whatsapp_config').select('phone_number_id').eq('account_id', accountId).maybeSingle(),
      db.from('whatsapp_config').select('account_id').eq('phone_number_id', sessionDigits).maybeSingle(),
    ])
    const ownPhone = (ownCfg.data as { phone_number_id?: string | null } | null)?.phone_number_id?.trim() ?? null
    const ownerAccountId = (ownerCfg.data as { account_id?: string | null } | null)?.account_id ?? null
    if ((ownPhone && ownPhone !== sessionDigits) || (ownerAccountId && ownerAccountId !== accountId)) {
      return { allowed: false, reason: 'other_owner', activeGateway: 'waha' }
    }
  }
  return { allowed: true }
}
