import type { SupabaseClient } from '@supabase/supabase-js'

import {
  isInsightChannel,
  isInsightGroup,
  normalizeSteps,
  type DashboardInsights,
  type FunnelStep,
  type InsightChannel,
  type InsightGroup,
  type InsightLead,
  type InsightStep,
  type InsightStepCounts,
} from './rules'

/** Presets oferecidos ao lado do "Personalizado" da referência. */
export const INSIGHT_RANGES = [7, 30, 90] as const
export type InsightRange = (typeof INSIGHT_RANGES)[number]
export const DEFAULT_INSIGHT_RANGE: InsightRange = 30

export function isInsightRange(value: number): value is InsightRange {
  return (INSIGHT_RANGES as readonly number[]).includes(value)
}

export function parseInsightRange(raw: string | null | undefined): InsightRange {
  const n = Number(raw)
  return isInsightRange(n) ? n : DEFAULT_INSIGHT_RANGE
}

export interface LoadInsightsParams {
  days: InsightRange
  timeZone: string
  channel?: InsightChannel
  group?: InsightGroup
  /** ISO do início (inclusive). Exige `end` para valer. */
  start?: string | null
  /** ISO do fim (exclusivo). */
  end?: string | null
  step?: FunnelStep
}

/**
 * Valida datas vindas de query string. Um `Date.parse` de `"2026-13-45"`
 * devolve NaN, e mandar NaN para o PostgREST não falha de forma óbvia —
 * ele serializa como string e o RPC cai no preset. Preferimos tratar
 * como "sem personalizado" e deixar a tela mostrar o preset.
 */
export function parseInsightDate(raw: string | null | undefined): string | null {
  if (!raw) return null
  const ts = Date.parse(raw)
  if (Number.isNaN(ts)) return null
  return new Date(ts).toISOString()
}

export function isValidInsightWindow(
  start: string | null,
  end: string | null,
): start is string {
  if (!start || !end) return false
  return Date.parse(start) < Date.parse(end)
}

interface RawInsightResponse {
  steps?: InsightStep[]
  groups?: { new?: number; active?: number }
  groupSteps?: {
    new?: Partial<InsightStepCounts>
    active?: Partial<InsightStepCounts>
  }
  sample?: InsightLead[]
  [key: string]: unknown
}

function emptyCounts(): InsightStepCounts {
  return { arrived: 0, firstMessage: 0, replied: 0, quote: 0, won: 0 }
}

function coerceCounts(raw: Partial<InsightStepCounts> | undefined): InsightStepCounts {
  const out = emptyCounts()
  if (!raw) return out
  for (const key of Object.keys(out) as (keyof InsightStepCounts)[]) {
    out[key] = Number(raw[key] ?? 0)
  }
  return out
}

/**
 * Normaliza a resposta antes de a tela ver. O RPC é a fonte, mas um
 * deploy do app que chegue antes da migration (ou um rollback do banco)
 * não deve quebrar a aba com `undefined.map`. Mesma postura dos
 * `parse*` do overview: degradar para zero, nunca lançar na tela.
 */
export function normalizeInsights(
  raw: RawInsightResponse | null | undefined,
  fallback: { channel: InsightChannel; group: InsightGroup; days: number },
): DashboardInsights {
  const steps = normalizeSteps(raw?.steps)
  return {
    generatedAt: String(raw?.generatedAt ?? new Date().toISOString()),
    timeZone: String(raw?.timeZone ?? 'UTC'),
    days: Number(raw?.days ?? fallback.days),
    channel: isInsightChannel(raw?.channel) ? raw.channel : fallback.channel,
    group: isInsightGroup(raw?.group) ? raw.group : fallback.group,
    periodStart: String(raw?.periodStart ?? ''),
    periodEnd: String(raw?.periodEnd ?? ''),
    previousStart: String(raw?.previousStart ?? ''),
    previousEnd: String(raw?.previousEnd ?? ''),
    custom: Boolean(raw?.custom),
    steps,
    groups: {
      new: Number(raw?.groups?.new ?? 0),
      active: Number(raw?.groups?.active ?? 0),
    },
    groupSteps: {
      new: coerceCounts(raw?.groupSteps?.new),
      active: coerceCounts(raw?.groupSteps?.active),
    },
    sample: Array.isArray(raw?.sample) ? raw.sample : [],
    initiatedByUs: Number(raw?.initiatedByUs ?? 0),
    instagramLinkedContacts: Number(raw?.instagramLinkedContacts ?? 0),
  }
}

export async function loadInsights(
  db: SupabaseClient,
  params: LoadInsightsParams,
): Promise<DashboardInsights> {
  const channel = params.channel ?? 'all'
  const group = params.group ?? 'all'
  const useCustom =
    Boolean(params.start && params.end) &&
    isValidInsightWindow(params.start ?? null, params.end ?? null)

  const { data, error } = await db.rpc('dashboard_insights', {
    p_days: params.days,
    p_tz: params.timeZone,
    p_channel: channel,
    p_group: group,
    p_start: useCustom ? params.start : null,
    p_end: useCustom ? params.end : null,
    p_step: params.step ?? 'arrived',
  })
  if (error) throw error

  return normalizeInsights(data as RawInsightResponse | null, {
    channel,
    group,
    days: params.days,
  })
}
