'use client'

import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DeltaBadge } from '@/components/dashboard/kpi-tile'
import { cn } from '@/lib/utils'
import type { StepChange } from '../rules'

/**
 * Cartão de indicador da aba Resultados.
 *
 * Diferente do `KpiTile` do overview em dois pontos que a referência
 * exige: o rodapé é uma FRASE (explica a conta em linguagem natural,
 * "19 dos 22...") em vez de um gráfico, e o cartão aceita `accent` para
 * o número herdar o tom do estado (bom/ruim) quando o indicador tem
 * direção — "Nenhuma venda" não é vermelho, é neutro.
 */
export function MetricCard({
  title,
  info,
  value,
  unit,
  change,
  footnote,
  empty,
  className,
}: {
  title: string
  info: string
  value: ReactNode
  unit?: ReactNode
  change?: StepChange
  /** Explicação da conta, sempre visível (não é tooltip). */
  footnote: ReactNode
  /** Quando verdadeiro, o valor é um estado vazio e fica em tom suave. */
  empty?: boolean
  className?: string
}) {
  const t = useTranslations('Dashboard.insights.cards')
  return (
    <Card size="sm" className={cn('gap-2 px-4 py-4', className)}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <span className="truncate">{title}</span>
        <Tooltip>
          <TooltipTrigger
            className="inline-flex shrink-0 rounded-full text-muted-foreground/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            aria-label={info}
          >
            <Info className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent className="max-w-xs text-left">{info}</TooltipContent>
        </Tooltip>
      </div>

      <p
        className={cn(
          'text-2xl leading-none font-semibold tracking-tight tabular-nums',
          empty ? 'text-muted-foreground' : 'text-foreground',
        )}
      >
        {value}
        {unit ? (
          <span className="ml-1 text-sm font-medium text-muted-foreground">{unit}</span>
        ) : null}
      </p>

      {change?.comparable ? (
        <div className="flex items-center gap-1.5">
          <DeltaBadge change={{ percent: change.percent, trend: change.trend, tone: toneFor(change) }} />
          <span className="text-xs text-muted-foreground">{t('vsPrevious')}</span>
        </div>
      ) : null}

      <p className="text-xs leading-relaxed text-muted-foreground">{footnote}</p>
    </Card>
  )
}

function toneFor(change: StepChange): 'good' | 'bad' | 'neutral' {
  if (change.trend === 'flat') return 'neutral'
  return change.trend === 'up' ? 'good' : 'bad'
}

export function MetricCardSkeleton() {
  return (
    <Card size="sm" className="gap-3 px-4 py-4">
      <div className="h-3 w-28 animate-pulse rounded bg-muted" />
      <div className="h-7 w-20 animate-pulse rounded bg-muted" />
      <div className="h-8 w-full animate-pulse rounded bg-muted" />
    </Card>
  )
}
