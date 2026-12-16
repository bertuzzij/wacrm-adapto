import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AstraCallsError,
  astraConfigured,
  astraContactName,
  astraGetContactName,
  astraGetContactPicture,
  astraMediaId,
  astraMediaPath,
  astraMediaReference,
  astraPhone,
  astraQuote,
  astraRecipient,
  astraRequest,
  astraSessionPath,
  clearAstraGroupNameCache,
  fetchAstraGroupName,
} from './astracalls'
import { astraDeliveryId, astraWebhookSecret } from './signature'

const ENV_KEYS = [
  'ASTRACALLS_URL',
  'ASTRACALLS_API_KEY',
  'ASTRACALLS_WEBHOOK_URL',
  'ASTRACALLS_WEBHOOK_SECRET',
] as const

const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  process.env.ASTRACALLS_URL = 'https://astra.internal:8080'
  process.env.ASTRACALLS_API_KEY = 'test-api-key'
  process.env.ASTRACALLS_WEBHOOK_URL = 'https://crm.example.com/api/whatsapp/astracalls-webhook'
  process.env.ASTRACALLS_WEBHOOK_SECRET = 'master-webhook-secret'
  clearAstraGroupNameCache()
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  vi.restoreAllMocks()
})

describe('astracalls helpers', () => {
  it('detects configuration only when all 4 env vars are set', () => {
    expect(astraConfigured()).toBe(true)
    delete process.env.ASTRACALLS_WEBHOOK_SECRET
    expect(astraConfigured()).toBe(false)
  })

  it('normalizes recipients and extracts valid phone numbers', () => {
    expect(astraRecipient('5511999998888@c.us')).toBe('5511999998888@s.whatsapp.net')
    expect(astraRecipient('120363000000000001@g.us')).toBe('120363000000000001@g.us')
    expect(astraRecipient('5511999998888')).toBe('5511999998888')

    expect(astraPhone('5511999998888:13@s.whatsapp.net')).toBe('5511999998888')
    expect(astraPhone('5511999998888@c.us')).toBe('5511999998888')
    expect(astraPhone('5511999998888')).toBe('5511999998888')
    expect(astraPhone('60838698344603@lid')).toBeNull()
    expect(astraPhone('1234')).toBeNull()
    expect(astraPhone(undefined)).toBeNull()
  })

  it('picks the first non-empty contact name field', () => {
    // A API devolve fullName: "" e o nome real em `name`/`pushName`.
    expect(astraContactName({ fullName: '', name: 'Marly', pushName: 'Marly' })).toBe('Marly')
    expect(astraContactName({ fullName: '', name: '', pushName: '  Ana  ' })).toBe('Ana')
    expect(astraContactName({ verifiedName: 'Tammy Santana' })).toBe('Tammy Santana')
    expect(astraContactName({ fullName: '', name: '', pushName: '' })).toBeNull()
    expect(astraContactName(null)).toBeNull()
  })

  it('treats hidden/missing profile picture as no photo, not an error', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'that user or group does not have a profile picture' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'the user has hidden their profile picture from you' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: 'https://pps.whatsapp.net/x.jpg' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'rate-overlimit' }), { status: 500 }))

    await expect(astraGetContactPicture('s1', '5511999998888@s.whatsapp.net')).resolves.toBeNull()
    await expect(astraGetContactPicture('s1', '5511999998888@s.whatsapp.net')).resolves.toBeNull()
    await expect(astraGetContactPicture('s1', '5511999998888@s.whatsapp.net')).resolves.toEqual({
      url: 'https://pps.whatsapp.net/x.jpg',
    })
    await expect(astraGetContactPicture('s1', '5511999998888@s.whatsapp.net')).rejects.toBeInstanceOf(AstraCallsError)
  })

  it('reads a single contact name and returns null when the contact has none', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: '5511999998888@c.us', verifiedName: 'Tammy Santana' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: '5511999998888@c.us', pictureId: '' }), { status: 200 }))

    await expect(astraGetContactName('s1', '5511999998888@s.whatsapp.net')).resolves.toBe('Tammy Santana')
    await expect(astraGetContactName('s1', '5511999998888@s.whatsapp.net')).resolves.toBeNull()
  })

  it('roundtrips media references and rejects malformed/traversal ids', () => {
    const encoded = astraMediaId('sess_abc-1', 'MSG_12345')
    expect(encoded.startsWith('astra_')).toBe(true)
    expect(astraMediaReference(encoded)).toEqual(['sess_abc-1', 'MSG_12345'])
    expect(astraMediaPath('sess_abc-1', 'MSG_12345')).toBe(
      '/api/sessions/sess_abc-1/messages/MSG_12345/media',
    )

    // Path traversal or invalid session/id characters must be rejected
    const bad = 'astra_' + Buffer.from(JSON.stringify(['../other', 'id'])).toString('base64url')
    expect(astraMediaReference(bad)).toBeNull()
    expect(astraMediaReference('waha_abc')).toBeNull()
    expect(astraMediaReference('astra_' + 'a'.repeat(1100))).toBeNull()
  })

  it('builds quotes stripping legacy WAHA prefixes', () => {
    expect(astraQuote('true_5511999998888@c.us_3EB0ABCD')).toEqual({ quotedMessageId: '3EB0ABCD' })
    expect(astraQuote(null)).toEqual({})
  })

  it('sends X-API-Key, X-Message-ID, handles 204 and maps non-OK status to AstraCallsError', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'm1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'nope' }), { status: 405 }))

    const r1 = await astraRequest<{ id: string }>(
      'PUT',
      `${astraSessionPath('s1')}/messages/react`,
      { to: '5511999998888', reaction: '👍' },
      'idem-1',
    )
    expect(r1).toEqual({ id: 'm1' })
    const [, init] = fetchMock.mock.calls[0]
    const h = init?.headers as Headers
    expect(init?.method).toBe('PUT')
    expect(h.get('X-API-Key')).toBe('test-api-key')
    expect(h.get('X-Message-ID')).toBe('idem-1')
    expect(h.get('Content-Type')).toBe('application/json')

    const r2 = await astraRequest<void>('DELETE', `${astraSessionPath('s1')}`)
    expect(r2).toBeUndefined()

    await expect(astraRequest('POST', '/api/sessions/s1/bad')).rejects.toMatchObject({
      name: 'AstraCallsError',
      status: 405,
    } satisfies Partial<AstraCallsError>)
  })

  it('caches group names with graceful fallback on upstream errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ name: 'Equipe Comercial' }), { status: 200 }))

    expect(await fetchAstraGroupName('s1', '120363@g.us')).toBe('Equipe Comercial')
    // Second call uses cache (no extra fetch)
    expect(await fetchAstraGroupName('s1', '120363@g.us')).toBe('Equipe Comercial')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    clearAstraGroupNameCache()
    fetchMock.mockResolvedValueOnce(new Response('err', { status: 500 }))
    expect(await fetchAstraGroupName('s1', '120363@g.us')).toBeNull()
  })
})

describe('Standard Webhooks HMAC signature verification', () => {
  function sign(session: string, id: string, ts: number, raw: string): Headers {
    const secret = astraWebhookSecret(session)
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
    const sig = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64')
    return new Headers({
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': `v1,${sig}`,
    })
  }

  it('accepts a valid per-session signature and supports multiple signatures in header', () => {
    const now = 1_765_000_000_000
    const ts = Math.floor(now / 1000)
    const raw = JSON.stringify({ type: 'message', timestamp: '2026-12-07T00:00:00Z', data: { session: 'sess_1' } })
    const headers = sign('sess_1', 'msg_abc123', ts, raw)
    expect(astraDeliveryId(raw, headers, 'sess_1', now)).toBe('msg_abc123')

    // Multi-signature rotation header
    headers.set('webhook-signature', `v1,invalidbase64== ${headers.get('webhook-signature')}`)
    expect(astraDeliveryId(raw, headers, 'sess_1', now)).toBe('msg_abc123')
  })

  it('rejects tampered payload, wrong session secret, stale timestamp, and missing headers', () => {
    const now = 1_765_000_000_000
    const ts = Math.floor(now / 1000)
    const raw = '{"type":"message","data":{"session":"sess_1"}}'
    const headers = sign('sess_1', 'msg_1', ts, raw)

    expect(astraDeliveryId(raw + ' ', headers, 'sess_1', now)).toBeNull()
    expect(astraDeliveryId(raw, headers, 'sess_other', now)).toBeNull()
    expect(astraDeliveryId(raw, headers, 'sess_1', now + 301_000)).toBeNull()
    expect(astraDeliveryId(raw, headers, 'sess_1', now - 301_000)).toBeNull()
    expect(astraDeliveryId(raw, new Headers(), 'sess_1', now)).toBeNull()
  })
})
