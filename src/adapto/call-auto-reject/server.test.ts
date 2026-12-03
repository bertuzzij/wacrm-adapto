import { beforeEach, describe, expect, it, vi } from 'vitest'

const { rejectWahaCallMock, wahaSendTextMock } = vi.hoisted(() => ({
  rejectWahaCallMock: vi.fn().mockResolvedValue(undefined),
  wahaSendTextMock: vi.fn().mockResolvedValue({ messageId: 'msg-1' }),
}))

vi.mock('@/lib/whatsapp/waha', () => ({
  rejectWahaCall: rejectWahaCallMock,
  wahaSendText: wahaSendTextMock,
}))

import { handleWahaCallReceived } from './server'

function makeDb(opts: {
  accountId?: string | null
  callConfig?: Record<string, unknown> | null
  cooldownLastRepliedAt?: string | null
}) {
  const upserts: Array<Record<string, unknown>> = []

  const db = {
    from: (table: string) => {
      if (table === 'whatsapp_config') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: opts.accountId ? { account_id: opts.accountId } : null,
                error: null,
              }),
            }),
          }),
        }
      }
      if (table === 'accounts') {
        return {
          select: (cols: string) => {
            if (cols === 'id') {
              return {
                limit: async () => ({
                  data: opts.accountId ? [{ id: opts.accountId }] : [],
                  error: null,
                }),
              }
            }
            return {
              eq: () => ({
                maybeSingle: async () => ({
                  data: { call_auto_reject: opts.callConfig ?? null },
                  error: null,
                }),
              }),
            }
          },
        }
      }
      if (table === 'waha_call_cooldowns') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: opts.cooldownLastRepliedAt
                    ? { last_replied_at: opts.cooldownLastRepliedAt }
                    : null,
                  error: null,
                }),
              }),
            }),
          }),
          upsert: async (row: Record<string, unknown>) => {
            upserts.push(row)
            return { error: null }
          },
        }
      }
      throw new Error(`Unexpected table ${table}`)
    },
  }

  return { db, upserts }
}

describe('handleWahaCallReceived', () => {
  beforeEach(() => {
    rejectWahaCallMock.mockClear()
    wahaSendTextMock.mockClear()
  })

  it('allows call within business hours when manual force is off', async () => {
    const { db } = makeDb({
      accountId: 'acc-1',
      callConfig: {
        forceReject: false,
        startTime: '08:00',
        endTime: '17:00',
        activeDays: [1, 2, 3, 4, 5],
        timezone: 'America/Sao_Paulo',
        autoReplyText: 'Indisponível',
        cooldownMinutes: 15,
      },
    })

    // Monday 10:00 BRT
    const result = await handleWahaCallReceived({
      db,
      myPhone: '5511999999999',
      callId: 'call-1',
      from: '5511888888888@c.us',
      replyTarget: '5511888888888',
      now: new Date('2026-11-30T13:00:00.000Z'),
    })

    expect(result).toEqual({ action: 'allowed', reason: 'within_hours' })
    expect(rejectWahaCallMock).not.toHaveBeenCalled()
    expect(wahaSendTextMock).not.toHaveBeenCalled()
  })

  it('rejects call and sends auto-reply when outside hours, then respects cooldown', async () => {
    const { db, upserts } = makeDb({
      accountId: 'acc-2',
      callConfig: {
        forceReject: false,
        startTime: '08:00',
        endTime: '17:00',
        activeDays: [1, 2, 3, 4, 5],
        timezone: 'America/Sao_Paulo',
        autoReplyText: 'Fora do horário',
        cooldownMinutes: 15,
      },
    })

    // Monday 20:00 BRT (23:00 UTC)
    const first = await handleWahaCallReceived({
      db,
      myPhone: '5511999999999',
      callId: 'call-2',
      from: '5511777777777@c.us',
      replyTarget: '5511777777777',
      now: new Date('2026-11-30T23:00:00.000Z'),
    })

    expect(first).toEqual({
      action: 'rejected',
      reason: 'outside_hours',
      replied: true,
      cooldownSkipped: false,
    })
    expect(rejectWahaCallMock).toHaveBeenCalledWith({
      from: '5511777777777@c.us',
      id: 'call-2',
    })
    expect(wahaSendTextMock).toHaveBeenCalledWith({
      to: '5511777777777',
      text: 'Fora do horário',
    })
    expect(upserts).toHaveLength(1)

    // Second call 2 minutes later: still rejected, but auto-reply skipped due to cooldown
    rejectWahaCallMock.mockClear()
    wahaSendTextMock.mockClear()

    const second = await handleWahaCallReceived({
      db,
      myPhone: '5511999999999',
      callId: 'call-3',
      from: '5511777777777@c.us',
      replyTarget: '5511777777777',
      now: new Date('2026-11-30T23:02:00.000Z'),
    })

    expect(second).toEqual({
      action: 'rejected',
      reason: 'outside_hours',
      replied: false,
      cooldownSkipped: true,
    })
    expect(rejectWahaCallMock).toHaveBeenCalledWith({
      from: '5511777777777@c.us',
      id: 'call-3',
    })
    expect(wahaSendTextMock).not.toHaveBeenCalled()
  })

  it('rejects call inside business hours when manual force is enabled', async () => {
    const { db } = makeDb({
      accountId: 'acc-3',
      callConfig: {
        forceReject: true,
        startTime: '08:00',
        endTime: '17:00',
        activeDays: [1, 2, 3, 4, 5],
        timezone: 'America/Sao_Paulo',
        autoReplyText: 'Em reunião',
        cooldownMinutes: 15,
      },
    })

    const result = await handleWahaCallReceived({
      db,
      myPhone: '5511999999999',
      callId: 'call-4',
      from: '5511666666666@c.us',
      replyTarget: '5511666666666',
      now: new Date('2026-11-30T13:00:00.000Z'),
    })

    expect(result).toEqual({
      action: 'rejected',
      reason: 'manual_force',
      replied: true,
      cooldownSkipped: false,
    })
    expect(rejectWahaCallMock).toHaveBeenCalledTimes(1)
    expect(wahaSendTextMock).toHaveBeenCalledTimes(1)
  })
})
