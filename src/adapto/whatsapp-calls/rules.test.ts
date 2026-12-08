import { describe, expect, it } from 'vitest'
import {
  buildAstraClientId,
  canTransitionCallStatus,
  computeCallDurationSeconds,
  formatCallDuration,
  isLiveCallStatus,
  isTerminalCallStatus,
  isUuid,
  mapAstraStatusToCallStatus,
  normalizeCallPeerPhone,
  parseAstraClientId,
  parseSseChunk,
  resolveEndedCallStatus,
} from './rules'

const ACC = '11111111-1111-4111-8111-111111111111'
const USR = '22222222-2222-4222-8222-222222222222'

describe('whatsapp-calls pure rules', () => {
  it('validates UUIDs and builds/parses AstraCalls client IDs', () => {
    expect(isUuid(ACC)).toBe(true)
    expect(isUuid('not-a-uuid')).toBe(false)
    const cid = buildAstraClientId(ACC, USR)
    expect(cid).toBe(`crm_${ACC}_${USR}`)
    expect(parseAstraClientId(cid)).toEqual({ accountId: ACC, userId: USR })
    expect(parseAstraClientId('astrachat_acc1_u9')).toBeNull()
    expect(parseAstraClientId('crm_bad_id')).toBeNull()
  })

  it('prevents terminal status regression and active->ringing regression', () => {
    expect(isTerminalCallStatus('ended')).toBe(true)
    expect(isLiveCallStatus('ringing')).toBe(true)
    expect(canTransitionCallStatus('ringing', 'active')).toBe(true)
    expect(canTransitionCallStatus('active', 'on_hold')).toBe(true)
    expect(canTransitionCallStatus('on_hold', 'active')).toBe(true)
    expect(canTransitionCallStatus('active', 'reconnecting')).toBe(true)
    expect(canTransitionCallStatus('reconnecting', 'active')).toBe(true)
    expect(canTransitionCallStatus('active', 'ended')).toBe(true)

    // Regressões proibidas
    expect(canTransitionCallStatus('ended', 'active')).toBe(false)
    expect(canTransitionCallStatus('auto_rejected', 'ringing')).toBe(false)
    expect(canTransitionCallStatus('missed', 'active')).toBe(false)
    expect(canTransitionCallStatus('active', 'ringing')).toBe(false)
    expect(canTransitionCallStatus('active', 'dialing')).toBe(false)
  })

  it('normalizes phone/JID variants including device suffix and @lid fallback', () => {
    expect(normalizeCallPeerPhone('5516996066156', null)).toBe('5516996066156')
    expect(normalizeCallPeerPhone('+55 (16) 99606-6156', null)).toBe('5516996066156')
    expect(normalizeCallPeerPhone(null, '5516996066156:60@s.whatsapp.net')).toBe('5516996066156')
    expect(normalizeCallPeerPhone(null, '5516996066156@c.us')).toBe('5516996066156')
    expect(normalizeCallPeerPhone(null, '123456789012345@lid')).toBe('123456789012345@lid')
    expect(normalizeCallPeerPhone('', '')).toBe('unknown')
  })

  it('maps AstraCalls statuses and held flag accurately', () => {
    expect(mapAstraStatusToCallStatus({ rawStatus: 'connected', direction: 'outbound' })).toBe('active')
    expect(mapAstraStatusToCallStatus({ rawStatus: 'connected', direction: 'outbound', held: true })).toBe('on_hold')
    expect(mapAstraStatusToCallStatus({ rawStatus: 'ringing', direction: 'outbound' })).toBe('dialing')
    expect(mapAstraStatusToCallStatus({ rawStatus: 'ringing', direction: 'inbound' })).toBe('ringing')
  })

  it('resolves terminal statuses accurately on call-ended', () => {
    expect(resolveEndedCallStatus({ currentStatus: 'auto_rejected', direction: 'inbound', reason: 'terminated' })).toBe('auto_rejected')
    expect(resolveEndedCallStatus({ currentStatus: 'ringing', direction: 'inbound', reason: 'timeout' })).toBe('missed')
    expect(resolveEndedCallStatus({ currentStatus: 'ringing', direction: 'inbound', reason: 'rejected' })).toBe('rejected')
    expect(resolveEndedCallStatus({ currentStatus: 'active', direction: 'inbound', answeredAt: '2026-12-08T10:00:00Z', reason: 'hangup' })).toBe('ended')
    expect(resolveEndedCallStatus({ currentStatus: 'dialing', direction: 'outbound', reason: 'error_network' })).toBe('failed')
  })

  it('computes and formats call durations', () => {
    expect(computeCallDurationSeconds('2026-12-08T10:00:00Z', '2026-12-08T10:02:05Z')).toBe(125)
    expect(computeCallDurationSeconds(null, '2026-12-08T10:02:05Z')).toBeNull()
    expect(formatCallDuration(0)).toBe('00:00')
    expect(formatCallDuration(125)).toBe('02:05')
    expect(formatCallDuration(3661)).toBe('1:01:01')
  })

  it('parses incremental SSE chunks safely across partial frames and comments', () => {
    const chunk1 = ': keepalive\r\n\r\ndata: {"type":"incoming","id":"c1"}\r\n\r\ndata: {"type":"call-en'
    const res1 = parseSseChunk(chunk1)
    expect(res1.events).toEqual([{ type: 'incoming', id: 'c1' }])
    expect(res1.rest).toBe('data: {"type":"call-en')

    const chunk2 = `${res1.rest}ded","id":"c1"}\n\ndata: not-json\n\n`
    const res2 = parseSseChunk(chunk2)
    expect(res2.events).toEqual([{ type: 'call-ended', id: 'c1' }])
    expect(res2.rest).toBe('')
  })
})
