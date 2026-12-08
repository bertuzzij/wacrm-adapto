import { astraPhone, astraRequest, AstraCallsError, astraSessionPath } from './astracalls'
import { astraWebhookSecret } from './signature'
import { gatewayDb, getGatewayBinding } from './server'

export interface AstraSessionWarning {
  code?: string
  level?: string
  title?: string
  detail?: string
}

interface AstraSession {
  id: string
  name: string
  jid?: string
  paired: boolean
  state: string
  recording?: boolean
  linkedDevices?: number
  warnings?: AstraSessionWarning[]
}

async function listSessions(): Promise<AstraSession[]> {
  return (await astraRequest<{ sessions?: AstraSession[] | null }>('GET', '/api/sessions')).sessions ?? []
}

export async function astraSessionStatus(sessionId: string) {
  const session = (await listSessions()).find(({ id }) => id === sessionId)
  return {
    ready: session?.state === 'open' && session.paired === true,
    phone: astraPhone(session?.jid),
    recording: Boolean(session?.recording),
    linkedDevices: typeof session?.linkedDevices === 'number' ? session.linkedDevices : null,
    warnings: Array.isArray(session?.warnings) ? session.warnings : [],
  }
}

export async function provisionAstraSession(accountId: string): Promise<string> {
  const db = gatewayDb()
  const { error: insertError } = await db.from('whatsapp_gateways')
    .upsert({ account_id: accountId }, { onConflict: 'account_id', ignoreDuplicates: true })
  if (insertError) throw new Error('Falha ao preparar vínculo do AstraCalls.')
  const existing = await getGatewayBinding('account_id', accountId)
  if (existing?.astra_session_id) return existing.astra_session_id

  const now = new Date().toISOString()
  const lease = new Date(Date.now() + 60_000).toISOString()
  const { data: claim, error } = await db.from('whatsapp_gateways').update({ provisioning_until: lease })
    .eq('account_id', accountId).is('astra_session_id', null)
    .or(`provisioning_until.is.null,provisioning_until.lt.${now}`).select('account_id').maybeSingle()
  if (error) throw new Error('Falha ao reservar vínculo do AstraCalls.')
  if (!claim) {
    const raced = await getGatewayBinding('account_id', accountId)
    if (raced?.astra_session_id) return raced.astra_session_id
    throw new AstraCallsError(409, 'A sessão está sendo preparada. Tente novamente em instantes.')
  }

  try {
    const name = `CRM ${accountId}`
    const saved = (await listSessions()).filter((session) => session.name === name)
    if (saved.length > 1) throw new AstraCallsError(409, 'Há mais de uma sessão AstraCalls vinculável a esta conta.')
    const { id } = saved[0] ?? await astraRequest<{ id: string }>('POST', '/api/sessions', { name })
    if (!id) throw new AstraCallsError(502)
    const { data: bound, error: saveError } = await db.from('whatsapp_gateways')
      .update({ astra_session_id: id, provisioning_until: null })
      .eq('account_id', accountId).eq('provisioning_until', lease).select('account_id').maybeSingle()
    if (saveError || !bound) throw new Error('Falha ao gravar a sessão do AstraCalls.')
    return id
  } finally {
    await db.from('whatsapp_gateways').update({ provisioning_until: null })
      .eq('account_id', accountId).eq('provisioning_until', lease)
  }
}

export async function ensureAstraWebhook(session: string) {
  const url = process.env.ASTRACALLS_WEBHOOK_URL?.trim()
  if (!url) throw new AstraCallsError(503)
  const path = `${astraSessionPath(session)}/webhooks`
  const { webhooks } = await astraRequest<{ webhooks?: Array<{ id: string; url: string; name: string }> | null }>('GET', path)
  const crmWebhook = (webhooks ?? []).find((webhook) => webhook.name === 'CRMWhats' && webhook.url === url)
  const body = {
    name: 'CRMWhats', url, secret: astraWebhookSecret(session), signatureFormat: 'standard-webhooks',
    events: [], ignoreGroups: false, ignoreFromMe: false,
  }
  const existingPath = crmWebhook ? `${path}/${encodeURIComponent(crmWebhook.id)}` : path
  const hook = await astraRequest<{ id: string }>(crmWebhook ? 'PUT' : 'POST', existingPath, body)
  const { ok } = await astraRequest<{ ok: boolean }>('POST', `${path}/${encodeURIComponent(hook.id)}/test`, {})
  if (!ok) throw new AstraCallsError(502, 'O CRM não confirmou a entrega do webhook do AstraCalls.')
}
