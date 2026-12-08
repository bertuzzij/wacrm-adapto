import { createHmac, timingSafeEqual } from 'node:crypto'

function signingKey(session: string): Buffer | null {
  const secret = process.env.ASTRACALLS_WEBHOOK_SECRET?.trim()
  return secret ? createHmac('sha256', secret).update(session).digest() : null
}

export function astraWebhookSecret(session: string): string {
  const key = signingKey(session)
  if (!key) throw new Error('Segredo de webhook do AstraCalls ausente.')
  return 'whsec_' + key.toString('base64')
}

export function astraDeliveryId(raw: string, headers: Headers, session: string, now = Date.now()): string | null {
  const key = signingKey(session)
  const id = headers.get('webhook-id')
  const timestamp = headers.get('webhook-timestamp')
  const signature = headers.get('webhook-signature')
  if (!key || !id || !/^[\w-]{1,128}$/.test(id) || !timestamp || !/^\d{10}$/.test(timestamp) || !signature) return null
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return null
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${raw}`).digest()
  const valid = signature.split(/\s+/).some((signed) => {
    if (!signed.startsWith('v1,')) return false
    const supplied = Buffer.from(signed.slice(3), 'base64')
    return supplied.length === expected.length && timingSafeEqual(supplied, expected)
  })
  return valid ? id : null
}
