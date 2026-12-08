import { describe, expect, it } from 'vitest'
import {
  filterCalls,
  formatTotalTalkTime,
  groupCallsByDay,
  matchesStatusFilter,
  summarizeCalls,
} from './history'
import type { CallStatus, WhatsAppCallRecord } from './types'

function makeCall(overrides: Partial<WhatsAppCallRecord> = {}): WhatsAppCallRecord {
  return {
    id: 'call-1',
    account_id: 'acc-1',
    conversation_id: null,
    contact_id: null,
    astra_session_id: 'sess-1',
    astra_call_id: 'astra-1',
    direction: 'inbound',
    call_type: 'voice',
    peer_phone: '5516996066156',
    peer_name: 'Maria',
    status: 'ended',
    handled_by_user_id: null,
    started_at: '2026-12-08T14:00:00.000Z',
    answered_at: '2026-12-08T14:00:10.000Z',
    ended_at: '2026-12-08T14:02:00.000Z',
    duration_seconds: 110,
    end_reason: null,
    recording_storage_path: null,
    recording_mime_type: null,
    recording_duration_seconds: null,
    metadata: {},
    created_at: '2026-12-08T14:00:00.000Z',
    updated_at: '2026-12-08T14:02:00.000Z',
    ...overrides,
  }
}

describe('call history filters', () => {
  // `ended` é o estado terminal de uma chamada que foi atendida, então o
  // filtro "atendidas" precisa incluí-lo — senão o filtro mais usado da tela
  // viria vazio.
  it('treats ended calls as answered', () => {
    expect(matchesStatusFilter('ended', 'answered')).toBe(true)
    expect(matchesStatusFilter('active', 'answered')).toBe(true)
    expect(matchesStatusFilter('on_hold', 'answered')).toBe(true)
    expect(matchesStatusFilter('reconnecting', 'answered')).toBe(true)
  })

  it('does not classify missed or rejected calls as answered', () => {
    expect(matchesStatusFilter('missed', 'answered')).toBe(false)
    expect(matchesStatusFilter('rejected', 'answered')).toBe(false)
    expect(matchesStatusFilter('auto_rejected', 'answered')).toBe(false)
    expect(matchesStatusFilter('failed', 'answered')).toBe(false)
  })

  it('matches specific status filters exactly', () => {
    expect(matchesStatusFilter('missed', 'missed')).toBe(true)
    expect(matchesStatusFilter('ended', 'missed')).toBe(false)
    expect(matchesStatusFilter('auto_rejected', 'auto_rejected')).toBe(true)
    // "recusada" e "recusada automaticamente" são filtros distintos: a
    // segunda é regra de horário/trava, não ação de um atendente.
    expect(matchesStatusFilter('auto_rejected', 'rejected')).toBe(false)
  })

  it('filters by direction and free-text search together', () => {
    const calls = [
      makeCall({ id: 'a', direction: 'inbound', peer_name: 'Maria Silva', peer_phone: '5516996066156' }),
      makeCall({ id: 'b', direction: 'outbound', peer_name: 'João Souza', peer_phone: '5511988887777' }),
      makeCall({ id: 'c', direction: 'outbound', peer_phone: '5516996066156', peer_name: null }),
    ]

    expect(filterCalls(calls, { direction: 'outbound' }).map((c) => c.id)).toEqual(['b', 'c'])
    expect(filterCalls(calls, { search: 'maria' }).map((c) => c.id)).toEqual(['a'])
    expect(filterCalls(calls, { search: '5516996066156' }).map((c) => c.id)).toEqual(['a', 'c'])
    expect(filterCalls(calls, { direction: 'outbound', search: 'joão' }).map((c) => c.id)).toEqual(['b'])
  })

  it('returns everything for the default filters', () => {
    const calls = [makeCall({ id: 'a' }), makeCall({ id: 'b', status: 'missed' })]
    expect(filterCalls(calls)).toHaveLength(2)
    expect(filterCalls(calls, { status: 'all', direction: 'all', search: '   ' })).toHaveLength(2)
  })
})

describe('call history totals', () => {
  // Tempo de toque de ligação perdida não é conversa. Somar
  // `duration_seconds` sem olhar o status inflava o KPI com chamadas que
  // ninguém atendeu.
  it('sums talk time only for answered calls', () => {
    const calls = [
      makeCall({ id: 'a', status: 'ended', duration_seconds: 120 }),
      makeCall({ id: 'b', status: 'missed', duration_seconds: 30 }),
      makeCall({ id: 'c', status: 'auto_rejected', duration_seconds: 12 }),
      makeCall({ id: 'd', status: 'ended', duration_seconds: 60 }),
    ]

    const totals = summarizeCalls(calls)
    expect(totals.total).toBe(4)
    expect(totals.answered).toBe(2)
    expect(totals.missed).toBe(2)
    expect(totals.talkSeconds).toBe(180)
  })

  it('ignores null and negative durations', () => {
    const calls = [
      makeCall({ id: 'a', status: 'ended', duration_seconds: null }),
      makeCall({ id: 'b', status: 'ended', duration_seconds: 0 }),
      makeCall({ id: 'c', status: 'ended', duration_seconds: 45 }),
    ]
    expect(summarizeCalls(calls).talkSeconds).toBe(45)
  })

  it('counts every non-answered terminal status as missed', () => {
    const statuses: CallStatus[] = ['missed', 'rejected', 'auto_rejected', 'failed']
    const calls = statuses.map((status, index) => makeCall({ id: `c${index}`, status }))
    expect(summarizeCalls(calls).missed).toBe(4)
    expect(summarizeCalls(calls).answered).toBe(0)
  })

  it('handles an empty list', () => {
    expect(summarizeCalls([])).toEqual({ total: 0, answered: 0, missed: 0, talkSeconds: 0 })
  })
})

describe('groupCallsByDay', () => {
  it('groups consecutive calls on the same local day', () => {
    const calls = [
      makeCall({ id: 'a', started_at: new Date(2026, 11, 8, 9, 0).toISOString() }),
      makeCall({ id: 'b', started_at: new Date(2026, 11, 8, 15, 30).toISOString() }),
      makeCall({ id: 'c', started_at: new Date(2026, 11, 7, 23, 59).toISOString() }),
    ]

    const groups = groupCallsByDay(calls)
    expect(groups).toHaveLength(2)
    expect(groups[0].day).toBe('2026-12-08')
    expect(groups[0].calls.map((c) => c.id)).toEqual(['a', 'b'])
    expect(groups[1].day).toBe('2026-12-07')
  })

  // A data vem do banco em UTC; agrupar pelo dia UTC jogaria uma ligação das
  // 21h em São Paulo para o dia seguinte.
  it('uses the local calendar day, not the UTC one', () => {
    const lateNight = new Date(2026, 11, 8, 22, 30)
    const groups = groupCallsByDay([makeCall({ started_at: lateNight.toISOString() })])
    expect(groups[0].day).toBe('2026-12-08')
  })

  it('skips rows with an unparseable timestamp', () => {
    const groups = groupCallsByDay([makeCall({ id: 'bad', started_at: 'not-a-date' })])
    expect(groups).toEqual([])
  })
})

describe('formatTotalTalkTime', () => {
  it('formats short durations in minutes', () => {
    expect(formatTotalTalkTime(30)).toBe('1min')
    expect(formatTotalTalkTime(60)).toBe('1min')
    expect(formatTotalTalkTime(59 * 60)).toBe('59min')
  })

  it('formats hours with and without leftover minutes', () => {
    expect(formatTotalTalkTime(3600)).toBe('1h')
    expect(formatTotalTalkTime(3600 + 12 * 60)).toBe('1h 12min')
    expect(formatTotalTalkTime(3 * 3600 + 5 * 60)).toBe('3h 5min')
  })

  it('degrades to 0min for empty or invalid input', () => {
    expect(formatTotalTalkTime(0)).toBe('0min')
    expect(formatTotalTalkTime(-5)).toBe('0min')
    expect(formatTotalTalkTime(Number.NaN)).toBe('0min')
  })
})
