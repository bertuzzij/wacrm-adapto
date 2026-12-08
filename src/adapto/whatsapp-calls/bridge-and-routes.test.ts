import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockGetGatewayBinding,
  mockGatewayDb,
  mockAstraFetch,
  mockAstraRequest,
  mockAstraSend,
  mockHandleAstraCallReceived,
  mockGetCurrentAccount,
  mockRequireRole,
} = vi.hoisted(() => ({
  mockGetGatewayBinding: vi.fn(),
  mockGatewayDb: vi.fn(),
  mockAstraFetch: vi.fn(),
  mockAstraRequest: vi.fn(),
  mockAstraSend: vi.fn(),
  mockHandleAstraCallReceived: vi.fn(),
  mockGetCurrentAccount: vi.fn(),
  mockRequireRole: vi.fn(),
}))

vi.mock('@/adapto/whatsapp-gateways/server', () => ({
  getGatewayBinding: mockGetGatewayBinding,
  gatewayDb: mockGatewayDb,
}))

vi.mock('@/adapto/whatsapp-gateways/astracalls', async () => {
  const actual = await vi.importActual<typeof import('@/adapto/whatsapp-gateways/astracalls')>(
    '@/adapto/whatsapp-gateways/astracalls',
  )
  return {
    ...actual,
    astraConfigured: () => true,
    astraFetch: mockAstraFetch,
    astraRequest: mockAstraRequest,
    astraSend: mockAstraSend,
  }
})

vi.mock('@/adapto/call-auto-reject/server', async () => {
  const actual = await vi.importActual<typeof import('@/adapto/call-auto-reject/server')>(
    '@/adapto/call-auto-reject/server',
  )
  return {
    ...actual,
    handleAstraCallReceived: mockHandleAstraCallReceived,
  }
})

vi.mock('@/lib/auth/account', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/account')>('@/lib/auth/account')
  return {
    ...actual,
    getCurrentAccount: mockGetCurrentAccount,
    requireRole: mockRequireRole,
  }
})

import { handleAstraSseEvent } from './bridge'
import {
  requireProtectedRecordingSource,
  syncCallRecordingFromWebhook,
  upsertCallState,
} from './server'
import { AstraCallsError } from '@/adapto/whatsapp-gateways/astracalls'
import { POST as startCallPost } from '@/app/api/adapto/calls/start/route'
import { POST as webrtcPost } from '@/app/api/adapto/calls/[id]/webrtc/route'
import { POST as acceptPost } from '@/app/api/adapto/calls/[id]/accept/route'
import { GET as recordingGet } from '@/app/api/adapto/calls/[id]/recording/route'
import { handleAstraCallReceived as realHandleAstraCallReceived } from '@/adapto/call-auto-reject/server'
import { buildAstraClientId } from './rules'

const ACC_A = '11111111-1111-4111-8111-111111111111'
const USER_1 = '22222222-2222-4222-8222-222222222222'
const USER_2 = '33333333-3333-4333-8333-333333333333'
const CALL_UUID = '44444444-4444-4444-8444-444444444444'

function createMockDb(options?: {
  existingCall?: Record<string, unknown> | null
  liveCalls?: Record<string, unknown>[]
  signedUrl?: string | null
}) {
  const upserts: Record<string, unknown>[] = []
  const updates: Record<string, unknown>[] = []

  const db = {
    upserts,
    updates,
    storage: {
      from: () => ({
        createSignedUrl: vi.fn(async () => ({
          data: options?.signedUrl ? { signedUrl: options.signedUrl } : null,
          error: options?.signedUrl ? null : { message: 'not found' },
        })),
      }),
    },
    from: (table: string) => {
      if (table === 'adapto_whatsapp_calls') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: options?.existingCall ?? null, error: null }),
              }),
              maybeSingle: async () => ({ data: options?.existingCall ?? null, error: null }),
            }),
            in: async () => ({ data: options?.liveCalls ?? [], error: null }),
          }),
          upsert: (payload: Record<string, unknown>) => {
            upserts.push(payload)
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: CALL_UUID, ...payload }, error: null }),
              }),
            }
          },
          update: (payload: Record<string, unknown>) => {
            updates.push(payload)
            const query = {
              eq: () => query,
              select: () => ({
                maybeSingle: async () => ({
                  data: { ...(options?.existingCall ?? { id: CALL_UUID }), ...payload },
                  error: null,
                }),
              }),
              then: (resolve: (v: unknown) => void) => resolve({ error: null }),
            }
            return query
          },
        }
      }
      return {
        select: () => ({
          eq: () => ({
            in: () => ({ limit: async () => ({ data: [], error: null }) }),
            eq: () => ({
              neq: () => ({
                order: () => ({
                  limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
                }),
              }),
              maybeSingle: async () => ({ data: null, error: null }),
            }),
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }
    },
  }
  return db
}

describe('AstraCalls SSE bridge & auto-reject coordination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('waits for the incoming event before creating an inbound video call', async () => {
    const db = createMockDb()
    mockGatewayDb.mockReturnValue(db)
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A, active_gateway: 'astracalls', astra_session_id: 'sess-1',
    })
    mockHandleAstraCallReceived.mockResolvedValue({ action: 'allowed' })
    await handleAstraSseEvent({
      type: 'call-status', sessionId: 'sess-1', id: 'video-call', status: 'ringing',
    })
    expect(db.upserts).toHaveLength(0)
    await handleAstraSseEvent({
      type: 'incoming', sessionId: 'sess-1', id: 'video-call', video: true, phone: '5516999998888',
    })
    expect(db.upserts).toEqual([expect.objectContaining({ direction: 'inbound', call_type: 'video', status: 'ringing' })])
  })

  it('does not mark a claimed call answered until acceptance is confirmed', async () => {
    const db = createMockDb({ existingCall: {
      id: CALL_UUID, account_id: ACC_A, status: 'ringing', direction: 'inbound',
      call_type: 'voice', peer_phone: '5516999998888', updated_at: new Date(0).toISOString(),
    } })
    mockGatewayDb.mockReturnValue(db)
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A, active_gateway: 'astracalls', astra_session_id: 'sess-1',
    })
    await handleAstraSseEvent({
      type: 'incoming-claimed', sessionId: 'sess-1', id: 'call-1', owner: buildAstraClientId(ACC_A, USER_1),
    })
    expect(db.updates).toEqual([expect.objectContaining({
      status: 'ringing', answered_at: null, handled_by_user_id: USER_1,
    })])
  })

  it('does not acknowledge a transient failure downloading the recording', async () => {
    mockGatewayDb.mockReturnValue(createMockDb({ existingCall: {
      id: CALL_UUID, account_id: ACC_A, recording_storage_path: null,
    } }))
    mockAstraFetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await expect(syncCallRecordingFromWebhook(ACC_A, 'sess-1', { callId: 'call-1' }))
      .rejects.toThrow('ainda não está disponível')
  })

  it('does not apply a snapshot older than a concurrent acceptance', async () => {
    const snapshotStartedAt = Date.now()
    const db = createMockDb({ existingCall: {
      id: CALL_UUID, account_id: ACC_A, status: 'active', handled_by_user_id: USER_1,
      updated_at: new Date(snapshotStartedAt + 5).toISOString(),
    } })
    mockGatewayDb.mockReturnValue(db)
    const result = await upsertCallState({
      accountId: ACC_A, astraSessionId: 'sess-1', astraCallId: 'call-1',
      direction: 'inbound', peerPhone: '5516999998888',
      status: 'ringing', handledByUserId: null, metadataPatch: { claimed: false }, snapshotStartedAt,
    })
    expect(result?.handled_by_user_id).toBe(USER_1)
    expect(db.updates).toHaveLength(0)
  })

  it('ignores incoming SSE events for accounts whose active_gateway is waha', async () => {
    const db = createMockDb()
    mockGatewayDb.mockReturnValue(db)
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A,
      active_gateway: 'waha',
      astra_session_id: 'sess-1',
    })

    await handleAstraSseEvent({
      type: 'incoming',
      sessionId: 'sess-1',
      id: 'call-1',
      phone: '5516999998888',
    })

    expect(mockHandleAstraCallReceived).not.toHaveBeenCalled()
    expect(db.upserts).toHaveLength(0)
  })

  it('records auto_rejected when call-auto-reject rejects an incoming call', async () => {
    const db = createMockDb()
    mockGatewayDb.mockReturnValue(db)
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A,
      active_gateway: 'astracalls',
      astra_session_id: 'sess-1',
    })
    mockHandleAstraCallReceived.mockResolvedValue({
      action: 'rejected',
      reason: 'outside_hours',
      replied: true,
    })

    await handleAstraSseEvent({
      type: 'incoming',
      sessionId: 'sess-1',
      id: 'call-2',
      phone: '5516999998888',
      name: 'Maria',
    })

    expect(db.upserts).toHaveLength(1)
    expect(db.upserts[0]).toMatchObject({
      account_id: ACC_A,
      astra_call_id: 'call-2',
      status: 'auto_rejected',
      direction: 'inbound',
      peer_phone: '5516999998888',
    })
  })

  it('records ringing when call-auto-reject allows the incoming call', async () => {
    const db = createMockDb()
    mockGatewayDb.mockReturnValue(db)
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A,
      active_gateway: 'astracalls',
      astra_session_id: 'sess-1',
    })
    mockHandleAstraCallReceived.mockResolvedValue({
      action: 'allowed',
      reason: 'within_hours',
    })

    await handleAstraSseEvent({
      type: 'incoming',
      sessionId: 'sess-1',
      id: 'call-3',
      phone: '5516999998888',
      video: true,
    })

    expect(db.upserts).toHaveLength(1)
    expect(db.upserts[0]).toMatchObject({
      status: 'ringing',
      call_type: 'video',
    })
  })

  it('reconciles orphaned live calls on call-list reconnect', async () => {
    const db = createMockDb({
      liveCalls: [
        {
          id: CALL_UUID,
          astra_session_id: 'sess-1',
          astra_call_id: 'orphan-1',
          direction: 'inbound',
          status: 'ringing',
          updated_at: new Date(0).toISOString(),
          answered_at: null,
        },
      ],
    })
    mockGatewayDb.mockReturnValue(db)

    await handleAstraSseEvent({ type: 'call-list', calls: [] })

    expect(db.updates).toHaveLength(1)
    expect(db.updates[0]).toMatchObject({
      status: 'missed',
      end_reason: 'reconciled_after_reconnect',
    })
  })

  it('real handleAstraCallReceived rejects via AstraCalls and sends auto-reply outside hours', async () => {
    const actualMod = await vi.importActual<typeof import('@/adapto/call-auto-reject/server')>(
      '@/adapto/call-auto-reject/server',
    )
    expect(typeof realHandleAstraCallReceived).toBe('function')

    const rejectSpy = vi.fn(async () => {})
    const replySpy = vi.fn(async () => {})
    const fakeDb = {
      from: (table: string) => {
        if (table === 'accounts') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    call_auto_reject: {
                      forceReject: true,
                      startTime: '08:00',
                      endTime: '18:00',
                      activeDays: [1, 2, 3, 4, 5],
                      timezone: 'America/Sao_Paulo',
                      autoReplyText: 'Não atendemos agora.',
                      cooldownMinutes: 0,
                    },
                  },
                }),
              }),
            }),
          }
        }
        return {}
      },
    }

    const result = await actualMod.handleAstraCallReceived({
      db: fakeDb,
      accountId: ACC_A,
      sessionId: 'sess-1',
      callId: 'call-99',
      callerTarget: '5516999998888',
      rejectCall: rejectSpy,
      sendAutoReply: replySpy,
    })

    expect(result).toEqual({
      action: 'rejected',
      reason: 'manual_force',
      replied: true,
      cooldownSkipped: false,
    })
    expect(rejectSpy).toHaveBeenCalledWith('sess-1', 'call-99')
    expect(replySpy).toHaveBeenCalledWith('sess-1', '5516999998888', 'Não atendemos agora.')
  })
})

describe('AstraCalls REST API routes security & contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('POST /api/adapto/calls/start blocks accounts not on AstraCalls (409)', async () => {
    mockRequireRole.mockResolvedValue({ accountId: ACC_A, userId: USER_1, role: 'agent', supabase: {} })
    mockGetGatewayBinding.mockResolvedValue({ account_id: ACC_A, active_gateway: 'waha', astra_session_id: null })

    const req = new Request('http://localhost/api/adapto/calls/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '5516999998888' }),
    })
    const res = await startCallPost(req)
    expect(res.status).toBe(409)
  })

  it('POST /api/adapto/calls/[id]/webrtc rejects another agent active call (403)', async () => {
    const db = createMockDb({
      existingCall: {
        id: CALL_UUID,
        account_id: ACC_A,
        astra_session_id: 'sess-1',
        astra_call_id: 'c-1',
        status: 'active',
        handled_by_user_id: USER_2,
      },
    })
    mockGatewayDb.mockReturnValue(db)
    mockRequireRole.mockResolvedValue({ accountId: ACC_A, userId: USER_1, role: 'agent' })
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A,
      active_gateway: 'astracalls',
      astra_session_id: 'sess-1',
    })

    const req = new Request(`http://localhost/api/adapto/calls/${CALL_UUID}/webrtc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sdp_offer: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' }),
    })
    const res = await webrtcPost(req, { params: Promise.resolve({ id: CALL_UUID }) })
    expect(res.status).toBe(403)
  })

  it('POST /api/adapto/calls/[id]/webrtc does not attach to an unclaimed ringing call', async () => {
    mockRequireRole.mockResolvedValue({ accountId: ACC_A, userId: USER_1, role: 'agent' })
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A, active_gateway: 'astracalls', astra_session_id: 'sess-1',
    })
    mockGatewayDb.mockReturnValue(createMockDb({ existingCall: {
      id: CALL_UUID, astra_session_id: 'sess-1', status: 'ringing', handled_by_user_id: null,
    } }))
    const request = new Request('http://localhost/calls/webrtc', {
      method: 'POST', body: JSON.stringify({ sdp_offer: 'v=0' }),
    })
    const result = await webrtcPost(request, { params: Promise.resolve({ id: CALL_UUID }) })
    expect(result.status).toBe(403)
    expect(mockAstraFetch).not.toHaveBeenCalled()
  })

  it('POST /api/adapto/calls/[id]/accept returns 409 when claimed by another agent', async () => {
    const db = createMockDb({
      existingCall: {
        id: CALL_UUID,
        account_id: ACC_A,
        astra_session_id: 'sess-1',
        astra_call_id: 'c-claim',
        status: 'ringing',
        direction: 'inbound',
        call_type: 'voice',
        peer_phone: '5516999998888',
      },
    })
    mockGatewayDb.mockReturnValue(db)
    mockRequireRole.mockResolvedValue({ accountId: ACC_A, userId: USER_1, role: 'agent' })
    mockGetGatewayBinding.mockResolvedValue({
      account_id: ACC_A,
      active_gateway: 'astracalls',
      astra_session_id: 'sess-1',
    })
    mockAstraFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: 'claimed by another client' }), { status: 409 }),
    )

    const req = new Request(`http://localhost/api/adapto/calls/${CALL_UUID}/accept`, { method: 'POST' })
    const res = await acceptPost(req, { params: Promise.resolve({ id: CALL_UUID }) })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain('Outro atendente')
  })

  it('GET /api/adapto/calls/[id]/recording enforces account prefix isolation and returns signed URL', async () => {
    mockGetCurrentAccount.mockResolvedValue({ accountId: ACC_A, userId: USER_1, role: 'viewer' })

    // 1. Tentativa de caminho de outra conta -> 403
    const badDb = createMockDb({
      existingCall: {
        id: CALL_UUID,
        account_id: ACC_A,
        recording_storage_path: 'account-other/evil.mp3',
      },
    })
    mockGatewayDb.mockReturnValue(badDb)
    const resForbidden = await recordingGet(new Request('http://localhost'), {
      params: Promise.resolve({ id: CALL_UUID }),
    })
    expect(resForbidden.status).toBe(403)

    // 2. Caminho válido da própria conta -> 200 com signed URL
    const goodDb = createMockDb({
      existingCall: {
        id: CALL_UUID,
        account_id: ACC_A,
        recording_storage_path: `account-${ACC_A}/call-1.mp3`,
        recording_mime_type: 'audio/mpeg',
        recording_duration_seconds: 42,
      },
      signedUrl: 'https://supabase.local/signed/call-1.mp3',
    })
    mockGatewayDb.mockReturnValue(goodDb)
    const resOk = await recordingGet(new Request('http://localhost'), {
      params: Promise.resolve({ id: CALL_UUID }),
    })
    expect(resOk.status).toBe(200)
    const json = (await resOk.json()) as { url: string; durationSeconds: number }
    expect(json.url).toBe('https://supabase.local/signed/call-1.mp3')
    expect(json.durationSeconds).toBe(42)

    // Sanity check client ID matches expected pattern
    expect(buildAstraClientId(ACC_A, USER_1)).toContain(ACC_A)
  })
})

describe('requireProtectedRecordingSource', () => {
  const ORIGINAL_URL = process.env.ASTRACALLS_URL
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.ASTRACALLS_URL = 'https://astracalls.test'
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (ORIGINAL_URL === undefined) delete process.env.ASTRACALLS_URL
    else process.env.ASTRACALLS_URL = ORIGINAL_URL
  })

  // Regressão: /recordings/{id} é pública por design no AstraCalls v1.1.8.
  // Uma versão anterior exigia 401/403 aqui e o toggle de gravação nunca
  // podia ser ativado (o 404 do id inexistente reprovava).
  it('aceita a rota pública de gravações quando o id de sondagem não existe', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }))
    await expect(requireProtectedRecordingSource()).resolves.toBeUndefined()
  })

  it('aceita quando o proxy protege a rota (401/403)', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(requireProtectedRecordingSource()).resolves.toBeUndefined()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(requireProtectedRecordingSource()).resolves.toBeUndefined()
  })

  it('recusa quando o AstraCalls responde erro inesperado', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }))
    await expect(requireProtectedRecordingSource()).rejects.toThrow(AstraCallsError)
  })

  it('recusa quando não foi possível falar com o AstraCalls', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(requireProtectedRecordingSource()).rejects.toThrow(AstraCallsError)
  })
})
