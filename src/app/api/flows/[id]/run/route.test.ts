import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeTables } from '@/lib/flows/fake-db.test-helper'

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  run: vi.fn(async () => ({ outcome: 'started', flow_run_id: 'run-manual' })),
  rateLimited: false,
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ accountId: 'acct-1', userId: 'agent-1' })),
  toErrorResponse: vi.fn(() => Response.json({ error: 'auth failed' }, { status: 403 })),
}))

vi.mock('@/adapto/entitlements/server', () => ({
  requireModule: vi.fn(async () => {}),
}))

vi.mock('@/lib/flows/engine', () => ({
  startManualFlowRun: h.run,
}))

vi.mock('@/lib/rate-limit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/rate-limit')>('@/lib/rate-limit')
  return {
    ...actual,
    checkRateLimit: () => ({ success: !h.rateLimited, remaining: 0, reset: Date.now() + 1000, limit: 30 }),
  }
})

vi.mock('@/lib/flows/admin-client', async () => {
  const { createFakeDb } = await import('@/lib/flows/fake-db.test-helper')
  return { supabaseAdmin: () => createFakeDb(h.tables as FakeTables) }
})

vi.mock('@/lib/supabase/server', async () => {
  const { createFakeDb } = await import('@/lib/flows/fake-db.test-helper')
  return {
    createClient: async () => ({
      ...createFakeDb(h.tables as FakeTables),
      auth: { getUser: async () => ({ data: { user: { id: 'agent-1' } } }) },
    }),
  }
})

import { POST } from './route'

function call(body: unknown = { conversation_id: 'cv-1' }) {
  return POST(
    new Request('http://localhost/api/flows/flow-1/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: 'flow-1' }) },
  )
}

beforeEach(() => {
  h.rateLimited = false
  h.run.mockClear()
  h.run.mockResolvedValue({ outcome: 'started', flow_run_id: 'run-manual' })
  h.tables = {
    flows: [
      {
        id: 'flow-1',
        account_id: 'acct-1',
        status: 'active',
        trigger_type: 'manual',
        entry_node_id: 'start',
      },
    ],
    conversations: [
      { id: 'cv-1', account_id: 'acct-1', contact_id: 'ct-1' },
    ],
  }
})

describe('POST /api/flows/[id]/run', () => {
  it('derives the contact from the conversation and starts the run', async () => {
    const res = await call()

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      outcome: 'started',
      flow_run_id: 'run-manual',
    })
    expect(h.run).toHaveBeenCalledWith({
      flowId: 'flow-1',
      accountId: 'acct-1',
      userId: 'agent-1',
      contactId: 'ct-1',
      conversationId: 'cv-1',
    })
  })

  it('requires conversation_id', async () => {
    const res = await call({})
    expect(res.status).toBe(400)
    expect(h.run).not.toHaveBeenCalled()
  })

  it('404s an unknown flow', async () => {
    h.tables.flows = []
    const res = await call()
    expect(res.status).toBe(404)
    expect(h.run).not.toHaveBeenCalled()
  })

  it('404s a draft flow', async () => {
    h.tables.flows = [{ ...h.tables.flows[0], status: 'draft' }]
    const res = await call()
    expect(res.status).toBe(404)
    expect(h.run).not.toHaveBeenCalled()
  })

  it('404s the welcome flow', async () => {
    h.tables.flows = [
      { ...h.tables.flows[0], trigger_type: 'first_inbound_message' },
    ]
    const res = await call()
    expect(res.status).toBe(404)
    expect(h.run).not.toHaveBeenCalled()
  })

  it('404s a conversation from another account', async () => {
    h.tables.conversations = []
    const res = await call()
    expect(res.status).toBe(404)
    expect(h.run).not.toHaveBeenCalled()
  })

  it('maps run_in_progress to 409', async () => {
    h.run.mockResolvedValue({ outcome: 'run_in_progress' } as never)
    const res = await call()
    expect(res.status).toBe(409)
  })

  it('maps not_runnable to 404 and run_error to 500', async () => {
    h.run.mockResolvedValue({ outcome: 'not_runnable' } as never)
    expect((await call()).status).toBe(404)

    h.run.mockResolvedValue({ outcome: 'run_error' } as never)
    expect((await call()).status).toBe(500)
  })

  it('429s when the per-user limiter trips', async () => {
    h.rateLimited = true
    const res = await call()
    expect(res.status).toBe(429)
    expect(h.run).not.toHaveBeenCalled()
  })
})
