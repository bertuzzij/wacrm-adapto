/**
 * Regras puras de recusa automática de ligações recebidas no modo WAHA.
 *
 * Sem I/O nem acesso ao banco — testável isoladamente.
 */

export interface CallAutoRejectConfig {
  /** Chave manual para forçar recusa imediata independente do horário. */
  forceReject: boolean
  /** Horário de início do atendimento por ligação (HH:mm). */
  startTime: string
  /** Horário de término do atendimento por ligação (HH:mm). */
  endTime: string
  /** Dias da semana ativos (0 = Domingo .. 6 = Sábado). */
  activeDays: number[]
  /** Fuso horário IANA (ex.: "America/Sao_Paulo"). */
  timezone: string
  /** Mensagem automática enviada ao recusar uma ligação. */
  autoReplyText: string
  /** Cooldown anti-spam em minutos entre respostas automáticas para o mesmo contato. */
  cooldownMinutes: number
}

export const DEFAULT_CALL_AUTO_REJECT_CONFIG: CallAutoRejectConfig = {
  forceReject: false,
  startTime: '08:00',
  endTime: '17:00',
  activeDays: [1, 2, 3, 4, 5],
  timezone: 'America/Sao_Paulo',
  autoReplyText:
    'Nosso horário de atendimento por ligação é das 08h às 17h. Envie um texto ou áudio por aqui.',
  cooldownMinutes: 15,
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function parseTimeToMinutes(hhmm: string): number | null {
  const m = TIME_RE.exec(hhmm.trim())
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

export function normalizeCallAutoRejectConfig(raw: unknown): CallAutoRejectConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CALL_AUTO_REJECT_CONFIG, activeDays: [...DEFAULT_CALL_AUTO_REJECT_CONFIG.activeDays] }
  }
  const obj = raw as Record<string, unknown>

  const forceReject =
    typeof obj.forceReject === 'boolean'
      ? obj.forceReject
      : DEFAULT_CALL_AUTO_REJECT_CONFIG.forceReject

  const startTime =
    typeof obj.startTime === 'string' && parseTimeToMinutes(obj.startTime) !== null
      ? obj.startTime.trim()
      : DEFAULT_CALL_AUTO_REJECT_CONFIG.startTime

  const endTime =
    typeof obj.endTime === 'string' && parseTimeToMinutes(obj.endTime) !== null
      ? obj.endTime.trim()
      : DEFAULT_CALL_AUTO_REJECT_CONFIG.endTime

  const activeDays = Array.isArray(obj.activeDays)
    ? Array.from(
        new Set(
          obj.activeDays.filter(
            (d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6,
          ),
        ),
      ).sort((a, b) => a - b)
    : [...DEFAULT_CALL_AUTO_REJECT_CONFIG.activeDays]

  const timezone =
    typeof obj.timezone === 'string' && obj.timezone.trim() && isValidTimezone(obj.timezone.trim())
      ? obj.timezone.trim()
      : DEFAULT_CALL_AUTO_REJECT_CONFIG.timezone

  const autoReplyText =
    typeof obj.autoReplyText === 'string'
      ? obj.autoReplyText
      : DEFAULT_CALL_AUTO_REJECT_CONFIG.autoReplyText

  const cooldownMinutes =
    typeof obj.cooldownMinutes === 'number' &&
    Number.isFinite(obj.cooldownMinutes) &&
    obj.cooldownMinutes >= 0
      ? Math.round(obj.cooldownMinutes)
      : DEFAULT_CALL_AUTO_REJECT_CONFIG.cooldownMinutes

  return {
    forceReject,
    startTime,
    endTime,
    activeDays,
    timezone,
    autoReplyText,
    cooldownMinutes,
  }
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export function localWeekdayAndMinutes(
  now: Date,
  timezone: string,
): { weekday: number; minutes: number } {
  const safeTz = isValidTimezone(timezone) ? timezone : DEFAULT_CALL_AUTO_REJECT_CONFIG.timezone
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)

  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')

  return {
    weekday: WEEKDAY_MAP[weekdayStr] ?? 1,
    minutes: hour * 60 + minute,
  }
}

export function isWithinCallHours(
  config: CallAutoRejectConfig,
  now: Date = new Date(),
): boolean {
  const start = parseTimeToMinutes(config.startTime)
  const end = parseTimeToMinutes(config.endTime)
  if (start === null || end === null || start === end) return false

  const { weekday, minutes } = localWeekdayAndMinutes(now, config.timezone)
  if (!config.activeDays.includes(weekday)) return false

  if (start < end) {
    return minutes >= start && minutes < end
  }
  // Janela que cruza a meia-noite (ex.: 22:00 -> 06:00).
  return minutes >= start || minutes < end
}

export type CallRejectDecision =
  | { reject: true; reason: 'manual_force' | 'outside_hours' }
  | { reject: false; reason: 'within_hours' }

export function shouldRejectCall(
  config: CallAutoRejectConfig,
  now: Date = new Date(),
): CallRejectDecision {
  if (config.forceReject) {
    return { reject: true, reason: 'manual_force' }
  }
  if (!isWithinCallHours(config, now)) {
    return { reject: true, reason: 'outside_hours' }
  }
  return { reject: false, reason: 'within_hours' }
}

export function isCooldownActive(
  lastRepliedAtIso: string | null | undefined,
  cooldownMinutes: number,
  now: Date = new Date(),
): boolean {
  if (!lastRepliedAtIso || cooldownMinutes <= 0) return false
  const lastMs = Date.parse(lastRepliedAtIso)
  if (!Number.isFinite(lastMs)) return false
  const elapsedMs = now.getTime() - lastMs
  return elapsedMs >= 0 && elapsedMs < cooldownMinutes * 60_000
}
