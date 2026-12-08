import { astraPhone } from '@/adapto/whatsapp-gateways/astracalls'
import type { CallDirection, CallStatus } from './types'

export const TERMINAL_CALL_STATUSES: ReadonlySet<CallStatus> = new Set([
  'ended',
  'missed',
  'rejected',
  'auto_rejected',
  'failed',
])

export const LIVE_CALL_STATUSES: ReadonlySet<CallStatus> = new Set([
  'ringing',
  'dialing',
  'active',
  'on_hold',
  'reconnecting',
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CLIENT_ID_RE =
  /^crm_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}

export function isTerminalCallStatus(status: CallStatus | string | null | undefined): boolean {
  return typeof status === 'string' && TERMINAL_CALL_STATUSES.has(status as CallStatus)
}

export function isLiveCallStatus(status: CallStatus | string | null | undefined): boolean {
  return typeof status === 'string' && LIVE_CALL_STATUSES.has(status as CallStatus)
}

/**
 * Impede regressão de estado: uma chamada já encerrada (ended/missed/rejected/
 * auto_rejected/failed) nunca volta para um estado ao vivo (ringing/active/etc.).
 */
export function canTransitionCallStatus(
  current: CallStatus | null | undefined,
  next: CallStatus,
): boolean {
  if (!current) return true
  if (current === next) return true
  if (isTerminalCallStatus(current)) {
    return false
  }
  if (current === 'active' && (next === 'ringing' || next === 'dialing')) {
    return false
  }
  return true
}

export function buildAstraClientId(accountId: string, userId: string): string {
  return `crm_${accountId}_${userId}`
}

export function parseAstraClientId(
  clientId: string | null | undefined,
): { accountId: string; userId: string } | null {
  if (typeof clientId !== 'string') return null
  const match = CLIENT_ID_RE.exec(clientId.trim())
  if (!match) return null
  return { accountId: match[1], userId: match[2] }
}

/**
 * Normaliza o número/identificador da outra ponta a partir dos campos `phone` e `peer`
 * vindos dos eventos SSE/REST do AstraCalls (aceita JIDs com `:device`, `@s.whatsapp.net`,
 * `@c.us`, `+55...` ou `@lid` como fallback).
 */
export function normalizeCallPeerPhone(
  phone?: string | null,
  peer?: string | null,
): string {
  for (const candidate of [phone, peer]) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue
    const trimmed = candidate.trim()
    const clean = astraPhone(trimmed.replace(/^\+/, ''))
    if (clean) return clean
    const digits = trimmed.replace(/\D/g, '')
    if (!trimmed.includes('@lid') && digits.length >= 8 && digits.length <= 15) {
      return digits
    }
  }
  const fallback = (peer ?? phone ?? '').trim()
  return fallback || 'unknown'
}

export function mapAstraStatusToCallStatus(args: {
  rawStatus?: string | null
  direction: CallDirection
  held?: boolean
  currentStatus?: CallStatus | null
}): CallStatus {
  const raw = (args.rawStatus ?? '').trim().toLowerCase()
  if (args.held) return 'on_hold'
  if (raw === 'connected' || raw === 'active' || raw === 'accepted' || raw === 'answered') {
    return 'active'
  }
  if (raw === 'held' || raw === 'hold' || raw === 'on_hold') {
    return 'on_hold'
  }
  if (raw === 'reconnecting') {
    return 'reconnecting'
  }
  if (raw === 'ended' || raw === 'terminated') {
    return 'ended'
  }
  if (raw === 'rejected' || raw === 'declined' || raw === 'busy') {
    return 'rejected'
  }
  if (raw === 'missed' || raw === 'timeout' || raw === 'no_answer') {
    return 'missed'
  }
  if (raw === 'failed' || raw === 'error') {
    return 'failed'
  }
  if (raw === 'ringing' || raw === 'calling' || raw === 'offering' || raw === 'dialing') {
    return args.direction === 'outbound' ? 'dialing' : 'ringing'
  }
  return args.currentStatus ?? (args.direction === 'outbound' ? 'dialing' : 'ringing')
}

export function resolveEndedCallStatus(args: {
  currentStatus?: CallStatus | null
  direction: CallDirection
  answeredAt?: string | null
  reason?: string | null
}): CallStatus {
  const { currentStatus, direction, answeredAt, reason } = args
  if (currentStatus === 'auto_rejected' || currentStatus === 'rejected') {
    return currentStatus
  }
  if (answeredAt || currentStatus === 'active' || currentStatus === 'on_hold' || currentStatus === 'reconnecting') {
    return 'ended'
  }
  const norm = (reason ?? '').trim().toLowerCase()
  if (norm.includes('reject') || norm.includes('declin') || norm.includes('busy')) {
    return 'rejected'
  }
  if (norm.includes('fail') || norm.includes('error')) {
    return 'failed'
  }
  if (direction === 'inbound') {
    return 'missed'
  }
  if (norm.includes('timeout') || norm.includes('no_answer') || norm.includes('missed') || norm.includes('unanswered')) {
    return 'missed'
  }
  return 'ended'
}

export function computeCallDurationSeconds(
  answeredAt: string | null | undefined,
  endedAt: string | null | undefined,
): number | null {
  if (!answeredAt || !endedAt) return null
  const startMs = Date.parse(answeredAt)
  const endMs = Date.parse(endedAt)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null
  return Math.max(0, Math.round((endMs - startMs) / 1000))
}

export function formatCallDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '00:00'
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

/**
 * Faz o parse incremental de frames SSE (`data: {...}\n\n`) vindos de `/api/events`
 * do AstraCalls. Preserva o restante incompleto no campo `rest`.
 */
export function parseSseChunk(
  buffer: string,
): { events: Record<string, unknown>[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n')
  const blocks = normalized.split('\n\n')
  const rest = blocks.pop() ?? ''
  const events: Record<string, unknown>[] = []

  for (const block of blocks) {
    const dataLines: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart())
      }
    }
    if (dataLines.length === 0) continue
    const raw = dataLines.join('\n').trim()
    if (!raw) continue
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Ignora frame malformado ou heartbeat não-JSON
    }
  }

  return { events, rest }
}
