// ============================================================
// Indicadores estratégicos — regras puras.
//
// Sem I/O de propósito: a conta que o painel mostra (taxa de
// resposta, "a cada 4,8 conversas", o selo de variação, o rótulo do
// período) é a parte que erra em silêncio quando muda. Os números
// aqui são os mesmos que a migration 097 devolve em `steps`; um teste
// que fixe os dois lados pega a divergência antes da tela.
// ============================================================

/** Degraus, na ordem do funil. A ordem é contrato: o payload do RPC é um array com estas chaves. */
export const FUNNEL_STEPS = ['arrived', 'firstMessage', 'replied', 'quote', 'won'] as const
export type FunnelStep = (typeof FUNNEL_STEPS)[number]

export const INSIGHT_CHANNELS = ['all', 'whatsapp', 'instagram'] as const
export type InsightChannel = (typeof INSIGHT_CHANNELS)[number]

export const INSIGHT_GROUPS = ['all', 'new', 'active'] as const
export type InsightGroup = (typeof INSIGHT_GROUPS)[number]

export interface InsightStep {
  key: FunnelStep
  count: number
  previousCount: number
}

export interface InsightLead {
  contactId: string | null
  conversationId: string
  name: string | null
  phone: string | null
  arrivedAt: string
  group: Exclude<InsightGroup, 'all'>
  initiatedByUs: boolean
}

export interface InsightStepCounts {
  arrived: number
  firstMessage: number
  replied: number
  quote: number
  won: number
}

export interface DashboardInsights {
  generatedAt: string
  timeZone: string
  days: number
  channel: InsightChannel
  group: InsightGroup
  periodStart: string
  periodEnd: string
  previousStart: string
  previousEnd: string
  custom: boolean
  steps: InsightStep[]
  groups: { new: number; active: number }
  groupSteps: { new: InsightStepCounts; active: InsightStepCounts }
  sample: InsightLead[]
  initiatedByUs: number
  instagramLinkedContacts: number
}

function isFunnelStep(value: unknown): value is FunnelStep {
  return typeof value === 'string' && (FUNNEL_STEPS as readonly string[]).includes(value)
}

export function isInsightChannel(value: unknown): value is InsightChannel {
  return typeof value === 'string' && (INSIGHT_CHANNELS as readonly string[]).includes(value)
}

export function isInsightGroup(value: unknown): value is InsightGroup {
  return typeof value === 'string' && (INSIGHT_GROUPS as readonly string[]).includes(value)
}

export function parseInsightChannel(raw: string | null | undefined): InsightChannel {
  return isInsightChannel(raw) ? raw : 'all'
}

export function parseInsightGroup(raw: string | null | undefined): InsightGroup {
  return isInsightGroup(raw) ? raw : 'all'
}

/** Reordena e completa o que o banco devolver, para a tela nunca renderizar um degrau faltando. */
export function normalizeSteps(steps: readonly InsightStep[] | null | undefined): InsightStep[] {
  return FUNNEL_STEPS.map((key) => {
    const found = (steps ?? []).find((s) => s.key === key)
    return {
      key,
      count: found?.count ?? 0,
      previousCount: found?.previousCount ?? 0,
    }
  })
}

export function stepCounts(steps: readonly InsightStep[]): InsightStepCounts {
  const byKey = countByKey(steps)
  return byKey
}

function countByKey(steps: readonly InsightStep[]): InsightStepCounts {
  const out: InsightStepCounts = { arrived: 0, firstMessage: 0, replied: 0, quote: 0, won: 0 }
  for (const step of steps) {
    if (isFunnelStep(step.key)) out[step.key] = step.count
  }
  return out
}

// ------------------------------------------------------------
// Conversões entre degraus
// ------------------------------------------------------------

/** Fração de `from` que chegou a `to`. `null` quando não há denominador. */
export function conversion(from: number, to: number): number | null {
  if (!from || from <= 0) return null
  return to / from
}

/**
 * Quantos leads ficaram para trás entre dois degraus. Nunca negativo:
 * se o banco devolver passo a passo invertido (não deveria — o RPC
 * aplica as condições em cascata), a tela mostra 0 em vez de "-3".
 */
export function droppedBetween(from: number, to: number): number {
  return Math.max(0, from - to)
}

/**
 * "A cada N conversas, uma virou orçamento" — a razão da referência.
 * Devolve `null` quando `to` é 0 (sem orçamento, a razão é infinita e
 * a tela deve dizer "Nenhum orçamento" em vez de "∞ conversas").
 */
export function ratio(from: number, to: number): number | null {
  if (!to || to <= 0) return null
  return from / to
}

/**
 * Percentual curto sem depender do `useFormatter` (que exige um
 * provider de i18n). A tela usa o formatter para o texto localizado e
 * esta função para os valores que os testes fixam.
 */
export function percentLabel(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${Math.round(value * 100)}%`
}

/** Arredonda "a cada N" para uma casa, como a referência (4,8). */
export function ratioLabel(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return (Math.round(value * 10) / 10).toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

// ------------------------------------------------------------
// Comparação com o período anterior
// ------------------------------------------------------------

export interface StepChange {
  percent: number | null
  trend: 'up' | 'down' | 'flat'
  /** false quando não há base de comparação (sem período anterior, ou grupo "em acompanhamento"). */
  comparable: boolean
}

/**
 * O período anterior só é comparável para chegadas novas. No grupo
 * "em acompanhamento" o coorte é, por definição, quem chegou ANTES da
 * janela — comparar com "antes do anterior" mediria outro grupo.
 * O RPC já devolve `previousCount: 0` nesse caso; a regra repete a
 * decisão aqui para a tela não depender de um 0 que pode ser real.
 */
export function stepChange(
  step: InsightStep,
  options: { group: InsightGroup; custom: boolean },
): StepChange {
  const comparable =
    step.key === 'arrived' && options.group !== 'active' && !options.custom
  if (!comparable || step.previousCount <= 0) {
    return { percent: null, trend: 'flat', comparable: false }
  }
  // Base pequena mentindo: com 1 lead no período anterior e 281 agora o
  // selo diria "+28.000%", que não é informação — é aritmética de
  // denominador minúsculo. Abaixo de 10 o número é ruído; a tela mostra
  // só a direção.
  if (step.previousCount < 10) {
    const trend =
      step.count > step.previousCount ? 'up' : step.count < step.previousCount ? 'down' : 'flat'
    return { percent: null, trend, comparable: trend !== 'flat' }
  }
  const percent = Math.round(((step.count - step.previousCount) / step.previousCount) * 100)
  return {
    percent,
    trend: step.count > step.previousCount ? 'up' : step.count < step.previousCount ? 'down' : 'flat',
    comparable: true,
  }
}

// ------------------------------------------------------------
// Rótulo do período
// ------------------------------------------------------------

export interface PeriodLabelInput {
  periodStart: string
  periodEnd: string
  timeZone: string
}

/**
 * "01/11 a 07/12" — formato curto da referência. Lê as datas em UTC
 * porque o RPC devolve o intervalo já resolvido no fuso do painel;
 * reconstruir um Date local deslocaria o dia em fusos negativos.
 */
export function periodLabel({ periodStart, periodEnd, timeZone }: PeriodLabelInput): string {
  const fmt = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: timeZone || 'UTC',
  })
  const start = fmt.format(new Date(periodStart))
  const end = fmt.format(new Date(periodEnd))
  return start === end ? start : `${start} a ${end}`
}

// ------------------------------------------------------------
// Nota do rodapé do funil
// ------------------------------------------------------------

/**
 * Explica a base do funil em uma linha. O caso `initiated > 0` importa:
 * 131 das 278 conversas criadas em 30 dias na conta de produção nasceram
 * de um envio nosso. Sem dizer isso, "chegaram" parece aquisição
 * quando parte é prospecção.
 */
export function funnelNote(input: {
  arrived: number
  initiatedByUs: number
  channel: InsightChannel
}): { key: 'note' | 'noteWithOutbound' | 'noteInstagram'; values: Record<string, number> } {
  if (input.channel === 'instagram') {
    return { key: 'noteInstagram', values: { arrived: input.arrived } }
  }
  if (input.initiatedByUs > 0) {
    return {
      key: 'noteWithOutbound',
      values: { arrived: input.arrived, outbound: input.initiatedByUs },
    }
  }
  return { key: 'note', values: { arrived: input.arrived } }
}
