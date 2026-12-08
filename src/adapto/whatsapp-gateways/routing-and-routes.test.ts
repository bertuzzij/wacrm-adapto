import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  getGatewayBinding: vi.fn(),
  gatewayRpc: vi.fn(),
  gatewayUpsert: vi.fn(),
  processAstraDelivery: vi.fn(),
  getCurrentAccount: vi.fn(),
  requireRole: vi.fn(),
  wahaGetSession: vi.fn(),
  wahaSendText: vi.fn(),
  astraSessionStatus: vi.fn(),
  provisionAstraSession: vi.fn(),
  ensureAstraWebhook: vi.fn(),
  invalidateCache: vi.fn(),
}))

vi.mock('./server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./server')>()
  return {
    ...actual,
    getGatewayBinding: h.getGatewayBinding,
    getWhatsAppGateway: async (accountId?: string) => {
      const binding = accountId ? await h.getGatewayBinding('account_id', accountId) : null
      if (binding?.active_gateway === 'astracalls') {
        if (!binding.astra_session_id) throw new Error('Vínculo do AstraCalls sem sessão.')
        return { kind: 'astracalls' as const, session: binding.astra_session_id }
      }
      return { kind: (binding?.active_gateway === 'waha' || Boolean(process.env.WAHA_URL?.trim())) ? 'waha' as const : 'meta' as const }
    },
    gatewayDb: () => ({
      rpc: h.gatewayRpc,
      from: () => ({
        upsert: h.gatewayUpsert,
        select: () => ({
          eq: () => ({
            eq: () => ({
              limit: async () => ({
                data: [{ conversations: { contact: { phone: '5511988887777', wa_user_id: null } } }],
              }),
            }),
          }),
        }),
      }),
    }),
  }
})

vi.mock('./deliveries', () => ({
  processAstraDelivery: h.processAstraDelivery,
}))

vi.mock('./setup', () => ({
  astraSessionStatus: h.astraSessionStatus,
  provisionAstraSession: h.provisionAstraSession,
  ensureAstraWebhook: h.ensureAstraWebhook,
}))

vi.mock('@/lib/auth/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/account')>()
  return {
    ...actual,
    getCurrentAccount: h.getCurrentAccount,
    requireRole: h.requireRole,
  }
})

vi.mock('@/lib/whatsapp/waha', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/whatsapp/waha')>()
  return {
    ...actual,
    wahaGetSession: h.wahaGetSession,
    wahaSendText: h.wahaSendText,
  }
})

vi.mock('@/adapto/webhook-perf/cache', () => ({
  invalidateWhatsappConfigCache: h.invalidateCache,
}))

import { ForbiddenError } from '@/lib/auth/account'
import {
  downloadMedia,
  sendInteractiveButtons,
  sendReactionMessage,
  sendTextMessage,
  sendTypingIndicator,
} from '@/lib/whatsapp/meta-api'
import { POST as astraWebhookPost } from '@/app/api/whatsapp/astracalls-webhook/route'
import { GET as gatewayGet, POST as gatewayPost } from '@/app/api/whatsapp/gateway/route'
import { astraMediaId } from './astracalls'
import { astraWebhookSecret } from './signature'

const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = [
  'WAHA_URL',
  'ASTRACALLS_URL',
  'ASTRACALLS_API_KEY',
  'ASTRACALLS_WEBHOOK_URL',
  'ASTRACALLS_WEBHOOK_SECRET',
  'ENCRYPTION_KEY',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  process.env.WAHA_URL = 'https://waha.internal'
  process.env.ASTRACALLS_URL = 'https://astra.internal:8080'
  process.env.ASTRACALLS_API_KEY = 'astra-key'
  process.env.ASTRACALLS_WEBHOOK_URL = 'https://crm.example.com/api/whatsapp/astracalls-webhook'
  process.env.ASTRACALLS_WEBHOOK_SECRET = 'master-secret'
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.test'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test'

  h.getGatewayBinding.mockReset()
  h.gatewayRpc.mockReset().mockResolvedValue({ data: true, error: null })
  h.gatewayUpsert.mockReset().mockResolvedValue({ error: null })
  h.processAstraDelivery.mockReset().mockResolvedValue(true)
  h.wahaGetSession.mockReset().mockResolvedValue({ name: 'default', status: 'WORKING', me: { id: '5511999990000@c.us' } })
  h.wahaSendText.mockReset().mockResolvedValue({ messageId: 'waha-msg-1' })
  h.astraSessionStatus.mockReset().mockResolvedValue({ ready: true, phone: '5511999990000' })
  h.provisionAstraSession.mockReset().mockResolvedValue('sess-astra-1')
  h.ensureAstraWebhook.mockReset().mockResolvedValue(undefined)
  h.invalidateCache.mockReset()
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  vi.restoreAllMocks()
})

describe('Dual-gateway routing in meta-api (C05, C06, C14)', () => {
  it('routes Account A to WAHA and Account B to AstraCalls simultaneously', async () => {
    h.getGatewayBinding.mockImplementation(async (_key: string, accountId: string) => {
      if (accountId === 'acct-waha') return { account_id: 'acct-waha', active_gateway: 'waha', astra_session_id: null }
      if (accountId === 'acct-astra') return { account_id: 'acct-astra', active_gateway: 'astracalls', astra_session_id: 'sess-b' }
      return null
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'astra-msg-1' }), { status: 200 }),
    )

    const rWaha = await sendTextMessage({
      accountId: 'acct-waha', phoneNumberId: '1', accessToken: 'tok', to: '5511988887777', text: 'Oi WAHA',
    })
    const rAstra = await sendTextMessage({
      accountId: 'acct-astra', phoneNumberId: '2', accessToken: 'tok', to: '5511988887777', text: 'Oi Astra',
    })

    expect(rWaha.messageId).toBe('waha-msg-1')
    expect(rAstra.messageId).toBe('astra-msg-1')
    expect(h.wahaSendText).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/sessions/sess-b/messages/text')
  })

  it('uses HTTP PUT (not POST) for AstraCalls reactions', async () => {
    h.getGatewayBinding.mockResolvedValue({
      account_id: 'acct-astra', active_gateway: 'astracalls', astra_session_id: 'sess-b',
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'react-1' }), { status: 200 }),
    )

    const res = await sendReactionMessage({
      accountId: 'acct-astra',
      phoneNumberId: '2',
      accessToken: 'tok',
      to: '5511988887777@c.us',
      targetMessageId: 'true_5511988887777@c.us_3EB0XYZ',
      emoji: '🔥',
      fromMe: true,
    })

    expect(res.messageId).toBe('react-1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/api/sessions/sess-b/messages/react')
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      to: '5511988887777@s.whatsapp.net',
      messageId: '3EB0XYZ',
      reaction: '🔥',
      fromMe: true,
    })
  })

  it('falls back buttons -> poll -> text ONLY on explicit 400/422/501 and never on 502', async () => {
    h.getGatewayBinding.mockResolvedValue({
      account_id: 'acct-astra', active_gateway: 'astracalls', astra_session_id: 'sess-b',
    })

    // 501 on buttons -> falls back to poll
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('unsupported', { status: 501 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'poll-1' }), { status: 200 }))

    const res = await sendInteractiveButtons({
      accountId: 'acct-astra',
      phoneNumberId: '2',
      accessToken: 'tok',
      to: '5511988887777',
      bodyText: 'Escolha',
      buttons: [{ id: 'a', title: 'Opção A' }, { id: 'b', title: 'Opção B' }],
    })
    expect(res.messageId).toBe('poll-1')
    expect(String(fetchMock.mock.calls[1][0])).toContain('/messages/poll')

    // 502 on buttons -> MUST throw without double-delivering fallback
    fetchMock.mockReset().mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
    await expect(sendInteractiveButtons({
      accountId: 'acct-astra',
      phoneNumberId: '2',
      accessToken: 'tok',
      to: '5511988887777',
      bodyText: 'Escolha',
      buttons: [{ id: 'a', title: 'Opção A' }],
    })).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('resolves typing indicator target from DB when args.to is omitted on AstraCalls', async () => {
    h.getGatewayBinding.mockResolvedValue({
      account_id: 'acct-astra', active_gateway: 'astracalls', astra_session_id: 'sess-b',
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )

    await sendTypingIndicator({
      accountId: 'acct-astra',
      phoneNumberId: '2',
      accessToken: 'tok',
      messageId: '3EB0INBOUND',
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/messages/seen')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      to: '5511988887777',
      messageIds: ['3EB0INBOUND'],
    })
    expect(String(fetchMock.mock.calls[1][0])).toContain('/messages/typing')
  })

  it('rejects oversized AstraCalls media downloads over 50MB', async () => {
    const mediaId = astraMediaId('sess-b', '3EB0HUGE')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('x', { status: 200, headers: { 'content-length': String(60 * 1024 * 1024) } }),
    )
    await expect(downloadMedia({ downloadUrl: mediaId, accessToken: 'tok' }))
      .rejects.toThrow(/download limit/i)
  })
})

describe('POST /api/whatsapp/astracalls-webhook (C09, C11)', () => {
  function signedRequest(bodyObj: unknown, session: string, deliveryId = 'wh_1') {
    const raw = JSON.stringify(bodyObj)
    const ts = Math.floor(Date.now() / 1000)
    const secret = astraWebhookSecret(session)
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
    const sig = createHmac('sha256', key).update(`${deliveryId}.${ts}.${raw}`).digest('base64')
    return new Request('https://crm.example.com/api/whatsapp/astracalls-webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'webhook-id': deliveryId,
        'webhook-timestamp': String(ts),
        'webhook-signature': `v1,${sig}`,
      },
      body: raw,
    })
  }

  it('rejects invalid signatures (401) and unknown sessions (404)', async () => {
    const badReq = new Request('https://crm.example.com/api/whatsapp/astracalls-webhook', {
      method: 'POST',
      body: JSON.stringify({ type: 'message', timestamp: '2026-12-07T00:00:00Z', data: { session: 'sess-1' } }),
    })
    expect((await astraWebhookPost(badReq)).status).toBe(401)

    h.getGatewayBinding.mockResolvedValueOnce(null)
    const unknownReq = signedRequest(
      { type: 'message', timestamp: '2026-12-07T00:00:00Z', data: { session: 'sess-unknown' } },
      'sess-unknown',
    )
    expect((await astraWebhookPost(unknownReq)).status).toBe(404)
  })

  it('verifies test webhooks and drops events for inactive gateways without side effects', async () => {
    h.getGatewayBinding.mockResolvedValueOnce({
      account_id: 'acct-1', active_gateway: 'waha', astra_session_id: 'sess-1',
    })
    const testRes = await astraWebhookPost(
      signedRequest({ type: 'test', timestamp: '2026-12-07T00:00:00Z', data: { session: 'sess-1' } }, 'sess-1'),
    )
    expect(testRes.status).toBe(200)
    expect(await testRes.json()).toEqual({ status: 'verified' })

    h.getGatewayBinding.mockResolvedValueOnce({
      account_id: 'acct-1', active_gateway: 'waha', astra_session_id: 'sess-1',
    })
    const inactiveRes = await astraWebhookPost(
      signedRequest({ type: 'message', timestamp: '2026-12-07T00:00:00Z', data: { session: 'sess-1' } }, 'sess-1'),
    )
    expect(inactiveRes.status).toBe(200)
    expect(await inactiveRes.json()).toEqual({ status: 'inactive' })
    expect(h.gatewayUpsert).not.toHaveBeenCalled()
    expect(h.processAstraDelivery).not.toHaveBeenCalled()
  })

  it('persists delivery durably and processes active AstraCalls events', async () => {
    h.getGatewayBinding.mockResolvedValueOnce({
      account_id: 'acct-1', active_gateway: 'astracalls', astra_session_id: 'sess-1',
    })
    const res = await astraWebhookPost(
      signedRequest({ type: 'message', timestamp: '2026-12-07T00:00:00Z', data: { session: 'sess-1', id: 'm1' } }, 'sess-1', 'wh_99'),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'processed' })
    expect(h.gatewayUpsert).toHaveBeenCalledTimes(1)
    expect(h.processAstraDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ account_id: 'acct-1' }),
      'sess-1',
      'wh_99',
    )
  })
})

describe('/api/whatsapp/gateway — selector, permissions & switch (C12, C13, C14)', () => {
  function supabaseWithPhone(phone: string | null) {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: phone ? { phone_number_id: phone } : null, error: null }),
          }),
        }),
      }),
    }
  }

  it('returns active gateway, availability and switchedAt for authenticated users', async () => {
    h.getCurrentAccount.mockResolvedValueOnce({
      accountId: 'acct-1', userId: 'u-1', role: 'agent', supabase: supabaseWithPhone('5511999990000'),
    })
    h.getGatewayBinding.mockResolvedValueOnce({
      account_id: 'acct-1', active_gateway: 'astracalls', astra_session_id: 'sess-1', switched_at: '2026-12-07T12:00:00Z',
    })

    const res = await gatewayGet()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      active: 'astracalls',
      canManage: false,
      switchedAt: '2026-12-07T12:00:00Z',
      available: { waha: true, astracalls: true },
      astra: { prepared: true, ready: true, phone: '5511999990000' },
      phone: '5511999990000',
    })
  })

  it('denies non-admin attempts to change gateway (403)', async () => {
    h.requireRole.mockRejectedValueOnce(new ForbiddenError('Admin required'))
    const res = await gatewayPost(new Request('https://crm.example.com/api/whatsapp/gateway', {
      method: 'POST',
      body: JSON.stringify({ action: 'activate', gateway: 'astracalls' }),
    }))
    expect(res.status).toBe(403)
  })

  it('blocks activation if phone mismatches account phone, and activates + invalidates cache when valid', async () => {
    h.requireRole.mockResolvedValue({
      accountId: 'acct-1', userId: 'admin-1', role: 'admin', supabase: supabaseWithPhone('5511999990000'),
    })
    h.getGatewayBinding.mockResolvedValue({
      account_id: 'acct-1', active_gateway: 'waha', astra_session_id: 'sess-1',
    })

    // Mismatched phone -> 409
    h.astraSessionStatus.mockResolvedValueOnce({ ready: true, phone: '5521911112222' })
    const mismatch = await gatewayPost(new Request('https://crm.example.com/api/whatsapp/gateway', {
      method: 'POST',
      body: JSON.stringify({ action: 'activate', gateway: 'astracalls' }),
    }))
    expect(mismatch.status).toBe(409)

    // Matching phone -> configures webhook, calls RPC, invalidates config cache
    h.astraSessionStatus.mockResolvedValueOnce({ ready: true, phone: '5511999990000' })
    const ok = await gatewayPost(new Request('https://crm.example.com/api/whatsapp/gateway', {
      method: 'POST',
      body: JSON.stringify({ action: 'activate', gateway: 'astracalls' }),
    }))
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ active: 'astracalls' })
    expect(h.ensureAstraWebhook).toHaveBeenCalledWith('sess-1')
    expect(h.gatewayRpc).toHaveBeenCalledWith('activate_whatsapp_gateway', expect.objectContaining({
      p_account_id: 'acct-1', p_gateway: 'astracalls', p_phone: '5511999990000', p_session_id: 'sess-1',
    }))
    expect(h.invalidateCache).toHaveBeenCalledWith('5511999990000')

    // Rollback to WAHA succeeds cleanly
    const backToWaha = await gatewayPost(new Request('https://crm.example.com/api/whatsapp/gateway', {
      method: 'POST',
      body: JSON.stringify({ action: 'activate', gateway: 'waha' }),
    }))
    expect(backToWaha.status).toBe(200)
    expect(await backToWaha.json()).toEqual({ active: 'waha' })
  })
})
