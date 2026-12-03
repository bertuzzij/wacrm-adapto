import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CALL_AUTO_REJECT_CONFIG,
  isCooldownActive,
  isWithinCallHours,
  normalizeCallAutoRejectConfig,
  shouldRejectCall,
} from './rules'

describe('call-auto-reject rules', () => {
  it('normalizes missing or invalid fields back to defaults', () => {
    expect(normalizeCallAutoRejectConfig(null)).toEqual(DEFAULT_CALL_AUTO_REJECT_CONFIG)
    expect(
      normalizeCallAutoRejectConfig({
        forceReject: true,
        startTime: 'bad',
        endTime: '18:30',
        activeDays: [5, 1, 99, 1],
        timezone: 'Invalid/Zone',
        autoReplyText: '',
        cooldownMinutes: -5,
      }),
    ).toEqual({
      forceReject: true,
      startTime: '08:00',
      endTime: '18:30',
      activeDays: [1, 5],
      timezone: 'America/Sao_Paulo',
      autoReplyText: '',
      cooldownMinutes: 15,
    })
  })

  it('allows calls inside business hours on active weekdays (America/Sao_Paulo)', () => {
    // 2026-11-30 is Monday. 10:00 BRT = 13:00 UTC.
    const mon10am = new Date('2026-11-30T13:00:00.000Z')
    expect(isWithinCallHours(DEFAULT_CALL_AUTO_REJECT_CONFIG, mon10am)).toBe(true)
    expect(shouldRejectCall(DEFAULT_CALL_AUTO_REJECT_CONFIG, mon10am)).toEqual({
      reject: false,
      reason: 'within_hours',
    })

    // Exact start boundary (08:00 BRT = 11:00 UTC) -> inside
    const mon8am = new Date('2026-11-30T11:00:00.000Z')
    expect(isWithinCallHours(DEFAULT_CALL_AUTO_REJECT_CONFIG, mon8am)).toBe(true)

    // Exact end boundary (17:00 BRT = 20:00 UTC) -> outside
    const mon5pm = new Date('2026-11-30T20:00:00.000Z')
    expect(isWithinCallHours(DEFAULT_CALL_AUTO_REJECT_CONFIG, mon5pm)).toBe(false)
    expect(shouldRejectCall(DEFAULT_CALL_AUTO_REJECT_CONFIG, mon5pm)).toEqual({
      reject: true,
      reason: 'outside_hours',
    })
  })

  it('rejects calls on inactive weekdays even during business hours', () => {
    // 2026-11-29 is Sunday. 10:00 BRT = 13:00 UTC.
    const sun10am = new Date('2026-11-29T13:00:00.000Z')
    expect(isWithinCallHours(DEFAULT_CALL_AUTO_REJECT_CONFIG, sun10am)).toBe(false)
    expect(shouldRejectCall(DEFAULT_CALL_AUTO_REJECT_CONFIG, sun10am)).toEqual({
      reject: true,
      reason: 'outside_hours',
    })
  })

  it('forces rejection when manual switch is on even inside business hours', () => {
    const mon10am = new Date('2026-11-30T13:00:00.000Z')
    const cfg = { ...DEFAULT_CALL_AUTO_REJECT_CONFIG, forceReject: true }
    expect(shouldRejectCall(cfg, mon10am)).toEqual({
      reject: true,
      reason: 'manual_force',
    })
  })

  it('supports overnight schedules', () => {
    const cfg = {
      ...DEFAULT_CALL_AUTO_REJECT_CONFIG,
      startTime: '22:00',
      endTime: '06:00',
      activeDays: [1, 2, 3, 4, 5],
    }
    // Monday 23:00 BRT = Tuesday 02:00 UTC
    const mon23 = new Date('2026-12-01T02:00:00.000Z')
    expect(isWithinCallHours(cfg, mon23)).toBe(true)
    // Monday 12:00 BRT = Monday 15:00 UTC
    const mon12 = new Date('2026-11-30T15:00:00.000Z')
    expect(isWithinCallHours(cfg, mon12)).toBe(false)
  })

  it('enforces anti-spam cooldown window', () => {
    const now = new Date('2026-11-30T15:00:00.000Z')
    expect(isCooldownActive('2026-11-30T14:50:00.000Z', 15, now)).toBe(true)
    expect(isCooldownActive('2026-11-30T14:45:00.000Z', 15, now)).toBe(false)
    expect(isCooldownActive('2026-11-30T14:59:00.000Z', 0, now)).toBe(false)
    expect(isCooldownActive(null, 15, now)).toBe(false)
  })
})
