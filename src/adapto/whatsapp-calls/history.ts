import type { CallStatus, WhatsAppCallRecord } from './types'

/**
 * Regras puras da tela `/calls` (histórico de ligações).
 *
 * Ficam separadas do componente para poderem ser testadas sem React — o
 * painel é basicamente uma tabela, e o que dá errado nela são as contas de
 * duração, os filtros e o agrupamento por dia.
 */

export type CallStatusFilter =
  | 'all'
  | 'answered'
  | 'missed'
  | 'rejected'
  | 'auto_rejected'

export type CallDirectionFilter = 'all' | 'inbound' | 'outbound'

/** Status que contam como "atendida" — inclui as que ainda estão no ar. */
const ANSWERED_STATUSES: ReadonlySet<CallStatus> = new Set([
  'active',
  'on_hold',
  'reconnecting',
  'ended',
])

/**
 * Um filtro de status só pode selecionar o que ele nomeia. `ended` é o
 * estado terminal de uma chamada atendida; `active`/`on_hold`/`reconnecting`
 * ainda estão em andamento mas já foram atendidas — para o usuário, todas
 * são "atendidas".
 */
export function matchesStatusFilter(
  status: CallStatus,
  filter: CallStatusFilter,
): boolean {
  if (filter === 'all') return true
  if (filter === 'answered') return ANSWERED_STATUSES.has(status)
  return status === filter
}

export function matchesDirectionFilter(
  direction: WhatsAppCallRecord['direction'],
  filter: CallDirectionFilter,
): boolean {
  return filter === 'all' || direction === filter
}

export function filterCalls(
  calls: WhatsAppCallRecord[],
  options: {
    status?: CallStatusFilter
    direction?: CallDirectionFilter
    search?: string
  } = {},
): WhatsAppCallRecord[] {
  const status = options.status ?? 'all'
  const direction = options.direction ?? 'all'
  const needle = options.search?.trim().toLowerCase() ?? ''

  return calls.filter((call) => {
    if (!matchesStatusFilter(call.status, status)) return false
    if (!matchesDirectionFilter(call.direction, direction)) return false
    if (!needle) return true
    const haystack = [call.peer_name, call.peer_phone, call.end_reason]
      .filter((value): value is string => typeof value === 'string')
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

export interface CallTotals {
  total: number
  answered: number
  missed: number
  /**
   * Segundos de conversa somados. Só conta chamadas atendidas — somar o
   * tempo de toque de uma ligação perdida inflaria o número com o que
   * ninguém chegou a ouvir.
   */
  talkSeconds: number
}

export function summarizeCalls(calls: WhatsAppCallRecord[]): CallTotals {
  let answered = 0
  let missed = 0
  let talkSeconds = 0

  for (const call of calls) {
    if (ANSWERED_STATUSES.has(call.status)) {
      answered += 1
      if (typeof call.duration_seconds === 'number' && call.duration_seconds > 0) {
        talkSeconds += call.duration_seconds
      }
      continue
    }
    if (call.status === 'missed' || call.status === 'rejected' || call.status === 'auto_rejected' || call.status === 'failed') {
      missed += 1
    }
  }

  return { total: calls.length, answered, missed, talkSeconds }
}

/** Agrupa por dia local (`yyyy-mm-dd`) preservando a ordem de entrada. */
export function groupCallsByDay(
  calls: WhatsAppCallRecord[],
): { day: string; calls: WhatsAppCallRecord[] }[] {
  const groups: { day: string; calls: WhatsAppCallRecord[] }[] = []
  for (const call of calls) {
    const at = new Date(call.started_at)
    if (Number.isNaN(at.getTime())) continue
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(
      at.getDate(),
    ).padStart(2, '0')}`
    const last = groups[groups.length - 1]
    if (last && last.day === day) last.calls.push(call)
    else groups.push({ day, calls: [call] })
  }
  return groups
}

/**
 * Soma segundos em texto curto para KPI ("3h 12min"). Segundos soltos não
 * ajudam numa linha de total; a precisão por chamada aparece na linha dela.
 */
export function formatTotalTalkTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0min'
  const totalMinutes = Math.floor(seconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${Math.max(minutes, 1)}min`
  if (minutes === 0) return `${hours}h`
  return `${hours}h ${minutes}min`
}
