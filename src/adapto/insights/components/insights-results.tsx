'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useFormatter, useTranslations } from 'next-intl'
import { ArrowUpRight, CalendarDays, TrendingUp } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { createClient } from '@/lib/supabase/client'
import { useEntitlements } from '@/adapto/entitlements/context'
import { APP_TIME_ZONE } from '@/i18n/time-zone'
import { cn } from '@/lib/utils'

import {
  INSIGHT_CHANNELS,
  INSIGHT_GROUPS,
  conversion,
  funnelNote,
  isInsightChannel,
  isInsightGroup,
  parseInsightChannel,
  parseInsightGroup,
  percentLabel,
  periodLabel,
  ratio,
  ratioLabel,
  stepChange,
  type DashboardInsights,
  type FunnelStep,
} from '../rules'
import {
  INSIGHT_RANGES,
  isValidInsightWindow,
  loadInsights,
  parseInsightDate,
  parseInsightRange,
  type InsightRange,
} from '../server'
import { Funnel, FunnelLegend } from './funnel'
import { LeadsSheet } from './leads-sheet'
import { MetricCard, MetricCardSkeleton } from './metric-card'

/**
 * Aba "Resultados" do Painel.
 *
 * O estado de filtros vive na query string (`?tab=resultados&range=30
 * &channel=whatsapp&group=new&from=&to=`) para o link ser
 * compartilhável e o botão voltar funcionar — mesmo padrão que o
 * overview já usa com `?range=`.
 *
 * A busca só acontece quando a aba está montada (o Painel a monta sob
 * demanda), para não dobrar o custo do RPC em toda visita.
 */
export function InsightsResults() {
  const t = useTranslations('Dashboard.insights')
  const format = useFormatter()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { hasModule } = useEntitlements()
  const showPipelines = hasModule('pipelines')

  const range = parseInsightRange(searchParams.get('range'))
  const channel = parseInsightChannel(searchParams.get('channel'))
  const group = parseInsightGroup(searchParams.get('group'))
  const customStart = parseInsightDate(searchParams.get('from'))
  const customEnd = parseInsightDate(searchParams.get('to'))
  const custom = isValidInsightWindow(customStart, customEnd)

  const [data, setData] = useState<DashboardInsights | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [selectedStep, setSelectedStep] = useState<FunnelStep>('arrived')
  const [leadsOpen, setLeadsOpen] = useState(false)
  const [leads, setLeads] = useState<DashboardInsights['sample']>([])
  const [leadsLoading, setLeadsLoading] = useState(false)
  const requestRef = useRef(0)

  const fetchInsights = useCallback(
    async (step: FunnelStep) => {
      const request = ++requestRef.current
      try {
        const next = await loadInsights(createClient(), {
          days: range,
          timeZone: APP_TIME_ZONE,
          channel,
          group,
          start: custom ? customStart : null,
          end: custom ? customEnd : null,
          step,
        })
        if (request !== requestRef.current) return
        setData(next)
        setFailed(false)
      } catch (err) {
        if (request !== requestRef.current) return
        console.error('[insights] load failed:', err)
        setFailed(true)
      } finally {
        if (request === requestRef.current) setLoading(false)
      }
    },
    [range, channel, group, custom, customStart, customEnd],
  )

  useEffect(() => {
    setLoading(true)
    void fetchInsights(selectedStep)
  }, [fetchInsights, selectedStep])

  // O filtro muda a URL; o fetch reage à URL, não ao clique. Um só
  // caminho de atualização.
  const patchParams = useCallback(
    (patch: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString())
      for (const [key, value] of Object.entries(patch)) {
        if (value == null || value === '') params.delete(key)
        else params.set(key, value)
      }
      params.set('tab', 'resultados')
      router.replace(`/dashboard?${params.toString()}`, { scroll: false })
    },
    [router, searchParams],
  )

  const openLeads = useCallback(
    async (step: FunnelStep) => {
      setSelectedStep(step)
      setLeadsOpen(true)
      setLeadsLoading(true)
      setLeads([])
      try {
        const next = await loadInsights(createClient(), {
          days: range,
          timeZone: APP_TIME_ZONE,
          channel,
          group,
          start: custom ? customStart : null,
          end: custom ? customEnd : null,
          step,
        })
        setLeads(next.sample)
      } catch (err) {
        console.error('[insights] leads failed:', err)
        toast.error(t('leads.loadFailed'))
      } finally {
        setLeadsLoading(false)
      }
    },
    [range, channel, group, custom, customStart, customEnd, t],
  )

  const counts = useMemo(() => {
    const byKey = new Map(data?.steps.map((s) => [s.key, s.count]) ?? [])
    return {
      arrived: byKey.get('arrived') ?? 0,
      firstMessage: byKey.get('firstMessage') ?? 0,
      replied: byKey.get('replied') ?? 0,
      quote: byKey.get('quote') ?? 0,
      won: byKey.get('won') ?? 0,
    }
  }, [data])

  const steps = data?.steps ?? []
  const note = funnelNote({
    arrived: counts.arrived,
    initiatedByUs: data?.initiatedByUs ?? 0,
    channel,
  })
  const period = data
    ? periodLabel({
        periodStart: data.periodStart,
        periodEnd: data.periodEnd,
        timeZone: data.timeZone,
      })
    : ''

  // Variação de chegadas contra o período anterior. Só o primeiro
  // degrau tem comparação: os demais descrevem o mesmo coorte, não o
  // período (ver `stepChange`).
  const arrivedChange = steps[0]
    ? stepChange(steps[0], { group, custom })
    : null

  if (failed && !data) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border py-16 text-center">
        <p className="text-sm text-muted-foreground">{t('loadFailed')}</p>
        <Button variant="outline" size="sm" onClick={() => void fetchInsights(selectedStep)}>
          {t('retry')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Linha de contexto + filtros, como na referência: a frase
          explica o que está sendo contado, o período aparece por
          extenso e os seletores ficam à direita. */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {t('title')}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
            aria-live="polite"
          >
            {period}
            {arrivedChange?.comparable ? (
              <span
                className={cn(
                  'rounded px-1 py-0.5 text-[10px] font-medium',
                  arrivedChange.trend === 'up'
                    ? 'bg-status-good/12 text-status-good'
                    : arrivedChange.trend === 'down'
                      ? 'bg-status-critical/12 text-status-critical'
                      : 'bg-muted text-muted-foreground',
                )}
              >
                {/* `stepChange.percent` já está em pontos percentuais
                    (20 = +20%). Passar `style: 'percent'` de novo
                    multiplicava por 100 e mostrava "+826.700%". */}
                {arrivedChange.percent == null
                  ? t('trendOnly')
                  : `${arrivedChange.percent > 0 ? '+' : ''}${format.number(arrivedChange.percent)}%`}
              </span>
            ) : null}
          </span>
          <Select
            value={channel}
            onValueChange={(value) => {
              if (isInsightChannel(value)) patchParams({ channel: value === 'all' ? null : value })
            }}
          >
            <SelectTrigger size="sm" className="max-w-40" aria-label={t('channelLabel')}>
              <SelectValue>{t(`channel.${channel}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {INSIGHT_CHANNELS.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`channel.${value}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <RangeControl
            value={range}
            onChange={(value) => patchParams({ range: String(value), from: null, to: null })}
          />
          <CustomRange
            key={`${customStart ?? 'none'}:${customEnd ?? 'none'}`}
            start={customStart}
            end={customEnd}
            active={custom}
            onApply={(from, to) =>
              patchParams({
                from: from ? from.slice(0, 10) : null,
                to: to ? to.slice(0, 10) : null,
              })
            }
            onClear={() => patchParams({ from: null, to: null })}
            disabled={loading}
          />
        </div>
      </div>

      {/* Grupo: um funil, três recortes. */}
      <Tabs
        value={group}
        onValueChange={(value) => {
          if (isInsightGroup(value)) patchParams({ group: value === 'all' ? null : value })
        }}
      >
        <TabsList aria-label={t('groupLabel')}>
          {INSIGHT_GROUPS.map((value) => {
            const countForGroup =
              value === 'new'
                ? (data?.groups.new ?? 0)
                : value === 'active'
                  ? (data?.groups.active ?? 0)
                  : (data?.groups.new ?? 0) + (data?.groups.active ?? 0)
            return (
              <TabsTrigger key={value} value={value} className="gap-1.5 px-3 text-xs">
                {t(`group.${value}`)}
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  {format.number(countForGroup)}
                </span>
              </TabsTrigger>
            )
          })}
        </TabsList>
      </Tabs>

      {/* Cartões. O de vendas some sem o módulo de pipelines. */}
      <div
        className={cn(
          'grid grid-cols-1 gap-3 sm:grid-cols-2',
          showPipelines ? 'xl:grid-cols-4' : 'xl:grid-cols-2',
        )}
      >
        {loading && !data ? (
          <>
            <MetricCardSkeleton />
            <MetricCardSkeleton />
            <MetricCardSkeleton />
            {showPipelines ? <MetricCardSkeleton /> : null}
          </>
        ) : (
          <>
            <MetricCard
              title={t('cards.replyRateTitle')}
              info={t('cards.replyRateInfo')}
              value={percentLabel(conversion(counts.firstMessage, counts.replied))}
              empty={counts.firstMessage === 0}
              footnote={t('cards.replyRateFootnote', {
                replied: format.number(counts.replied),
                total: format.number(counts.firstMessage),
              })}
            />
            <MetricCard
              title={t('cards.conversationsPerQuoteTitle')}
              info={t('cards.conversationsPerQuoteInfo')}
              value={ratioLabel(ratio(counts.replied, counts.quote))}
              unit={t('cards.conversationsPerQuoteUnit')}
              empty={counts.quote === 0}
              footnote={
                counts.quote === 0
                  ? t('cards.conversationsPerQuoteEmpty')
                  : t('cards.conversationsPerQuoteFootnote', {
                      ratio: ratioLabel(ratio(counts.replied, counts.quote)),
                      replied: format.number(counts.replied),
                      quotes: format.number(counts.quote),
                    })
              }
            />
            {showPipelines ? (
              <>
                <MetricCard
                  title={t('cards.quotesPerSaleTitle')}
                  info={t('cards.quotesPerSaleInfo')}
                  value={ratioLabel(ratio(counts.quote, counts.won))}
                  unit={t('cards.quotesPerSaleUnit')}
                  empty={counts.won === 0}
                  footnote={
                    counts.won === 0
                      ? t('cards.quotesPerSaleEmpty')
                      : t('cards.quotesPerSaleFootnote', {
                          quotes: format.number(counts.quote),
                          won: format.number(counts.won),
                        })
                  }
                />
                <MetricCard
                  title={t('cards.wonTitle')}
                  info={t('cards.wonInfo')}
                  value={format.number(counts.won)}
                  unit={t('cards.wonUnit')}
                  empty={counts.won === 0}
                  footnote={
                    counts.won === 0
                      ? t('cards.wonEmpty')
                      : t('cards.wonFootnote', {
                          rate: percentLabel(conversion(counts.arrived, counts.won)) ?? t('none'),
                        })
                  }
                />
              </>
            ) : null}
          </>
        )}
      </div>

      {/* Funil + legenda, na proporção da referência. */}
      {showPipelines ? (
        <Card className="gap-3 py-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5">
              <TrendingUp className="size-4 text-muted-foreground" aria-hidden />
              {t('funnel.title')}
            </CardTitle>
            <CardDescription>{t('funnel.description')}</CardDescription>
            <CardAction>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void openLeads(selectedStep)}
                className="gap-1"
              >
                {t('funnel.viewLeads')}
                <ArrowUpRight className="size-3.5" aria-hidden />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <Funnel steps={steps} selected={selectedStep} onSelectStep={openLeads} />
            <div className="flex flex-col justify-center">
              <FunnelLegend steps={steps} onSelectStep={openLeads} />
            </div>
          </CardContent>
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground">
              {t(`funnel.${note.key}`, note.values)}
            </p>
            {channel !== 'whatsapp' && (data?.instagramLinkedContacts ?? 0) === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground/80">{t('funnel.noInstagramContacts')}</p>
            ) : null}
            {group === 'all' && counts.arrived > 0 ? (
              <p className="mt-1 text-xs text-muted-foreground/80">
                {t('funnel.groupBreakdown', {
                  new: format.number(data?.groups.new ?? 0),
                  active: format.number(data?.groups.active ?? 0),
                })}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <Card className="gap-3 py-4">
          <CardHeader>
            <CardTitle>{t('funnel.title')}</CardTitle>
            <CardDescription>{t('pipelinesDisabled')}</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <Funnel
              steps={steps.slice(0, 3)}
              selected={selectedStep}
              onSelectStep={openLeads}
            />
            <div className="flex flex-col justify-center">
              <FunnelLegend steps={steps.slice(0, 3)} onSelectStep={openLeads} />
            </div>
          </CardContent>
        </Card>
      )}

      <LeadsSheet
        open={leadsOpen}
        onOpenChange={setLeadsOpen}
        step={selectedStep}
        leads={leads}
        loading={leadsLoading}
      />
    </div>
  )
}

// ------------------------------------------------------------
// Controles
// ------------------------------------------------------------

function RangeControl({
  value,
  onChange,
}: {
  value: InsightRange
  onChange: (value: InsightRange) => void
}) {
  const t = useTranslations('Dashboard.insights')
  return (
    <Tabs value={String(value)} onValueChange={(v) => onChange(Number(v) as InsightRange)}>
      <TabsList aria-label={t('rangeLabel')}>
        {INSIGHT_RANGES.map((r) => (
          <TabsTrigger key={r} value={String(r)} className="px-2.5 text-xs">
            {t(`range.${r}`)}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )
}

/**
 * O estado do formulário nasce das props e é remontado pelo `key` que o
 * chamador passa (`start`/`end`). Sincronizar props com `setState`
 * dentro de um effect dispararia renderização em cascata — o padrão
 * recomendado é remontar.
 */
function CustomRange({
  start,
  end,
  active,
  onApply,
  onClear,
  disabled,
}: {
  start: string | null
  end: string | null
  active: boolean
  onApply: (start: string | null, end: string | null) => void
  onClear: () => void
  disabled?: boolean
}) {
  const t = useTranslations('Dashboard.insights')
  const [from, setFrom] = useState(start?.slice(0, 10) ?? '')
  const [to, setTo] = useState(end?.slice(0, 10) ?? '')
  const [open, setOpen] = useState(false)

  const invalid = Boolean(from && to && Date.parse(from) >= Date.parse(to))

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-lg border border-input px-2.5 text-xs text-foreground hover:bg-muted',
          active && 'border-primary text-primary',
        )}
      >
        <CalendarDays className="size-3.5" aria-hidden />
        {active ? t('customActive') : t('custom')}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3">
        <p className="text-xs font-medium text-foreground">{t('customTitle')}</p>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="insights-from" className="text-xs text-muted-foreground">
              {t('customFrom')}
            </Label>
            <Input
              id="insights-from"
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="insights-to" className="text-xs text-muted-foreground">
              {t('customTo')}
            </Label>
            <Input
              id="insights-to"
              type="date"
              value={to}
              min={from || undefined}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
        </div>
        {invalid ? (
          <p className="text-xs text-destructive">{t('customInvalid')}</p>
        ) : null}
        <div className="flex justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onClear()
              setOpen(false)
            }}
            disabled={disabled}
          >
            {t('customClear')}
          </Button>
          <Button
            size="sm"
            disabled={disabled || invalid || !from || !to}
            onClick={() => {
              onApply(new Date(from).toISOString(), new Date(to).toISOString())
              setOpen(false)
            }}
          >
            {t('customApply')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
