'use client'

import { useId } from 'react'
import { useFormatter, useTranslations } from 'next-intl'

import { cn } from '@/lib/utils'
import { FUNNEL_STEPS, conversion, type InsightStep } from '../rules'

/**
 * Funil "Do lead à venda" em SVG puro.
 *
 * Por que não o `FunnelChart` do recharts (já nas deps): o desenho da
 * referência tem o valor e o rótulo DENTRO do trapézio, alternância de
 * tom por degrau e uma escala relativa ao topo (não ao degrau seguinte).
 * No recharts isso vira uma pilha de overrides de label/tooltip, e o
 * `<ResponsiveContainer>` atrapalha o print e o SSR. Em SVG são ~60
 * linhas sob controle, com `role="img"` e um `aria-label` que descreve
 * o funil inteiro — o recharts não daria isso de graça.
 *
 * Geometria: `top` e `bottom` do trapézio são proporcionais a
 * `count / max`, então um degrau com metade dos leads tem metade da
 * largura. Degrau com 0 ainda desenha uma faixa mínima para o rótulo
 * não colidir com o vizinho.
 */

const VIEW_W = 720
const ROW_H = 58
const GAP = 4
const MIN_W = 120

export function Funnel({
  steps,
  selected,
  onSelectStep,
  className,
}: {
  steps: InsightStep[]
  selected: string | null
  onSelectStep: (key: InsightStep['key']) => void
  className?: string
}) {
  const t = useTranslations('Dashboard.insights.funnel')
  const format = useFormatter()
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')

  const max = Math.max(1, ...steps.map((s) => s.count))

  // Largura proporcional ao topo, com uma redução mínima por degrau.
  // Sem ela, um funil em que os quatro primeiros degraus têm a mesma
  // contagem (caso real do grupo "em acompanhamento": 4/4/4/4) desenha
  // quatro retângulos idênticos e deixa de parecer um funil. A queda
  // mínima é visual — o número dentro de cada faixa continua sendo a
  // verdade.
  const STEP_TAPER = 0.035
  const widthFor = (count: number, index: number) => {
    const proportional = (count / max) * VIEW_W
    const tapered = proportional * (1 - index * STEP_TAPER)
    return Math.max(MIN_W, Math.round(tapered))
  }

  // O path do trapézio: topo e base com larguras diferentes, centrados.
  const trapezoid = (top: number, bottom: number, y: number, h: number) => {
    const tx = (VIEW_W - top) / 2
    const bx = (VIEW_W - bottom) / 2
    return `M${tx},${y} L${tx + top},${y} L${bx + bottom},${y + h} L${bx},${y + h} Z`
  }

  // `-GAP` removia a folga depois da última linha; com zero degraus
  // (estado de carregamento ou plano sem pipelines) dava altura
  // negativa e o SVG logava "A negative value is not valid".
  const height = Math.max(ROW_H, steps.length * (ROW_H + GAP) - GAP)

  const ariaLabel = steps
    .map((s) => `${t(`label.${s.key}`)}: ${s.count}`)
    .join('; ')

  return (
    <div className={cn('w-full', className)}>
      <svg
        viewBox={`0 0 ${VIEW_W} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id={`funnel-${uid}-even`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.9" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.72" />
          </linearGradient>
          <linearGradient id={`funnel-${uid}-odd`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary-soft)" stopOpacity="1" />
            <stop offset="100%" stopColor="var(--primary-soft-2, var(--primary-soft))" stopOpacity="1" />
          </linearGradient>
        </defs>

        {steps.map((step, index) => {
          const top = widthFor(step.count, index)
          // A base encolhe em direção ao próximo degrau, mas nunca
          // abaixo do mínimo — o trapézio não pode virar triângulo.
          const next = steps[index + 1]
          const bottom = next
            ? widthFor(next.count, index + 1)
            : Math.max(MIN_W, top * 0.86)
          const y = index * (ROW_H + GAP)
          const filled = index % 2 === 0 ? `url(#funnel-${uid}-even)` : `url(#funnel-${uid}-odd)`
          const isSelected = selected === step.key
          const isZero = step.count === 0

          return (
            <g
              key={step.key}
              onClick={() => onSelectStep(step.key)}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={t('selectStep', { step: t(`label.${step.key}`), count: step.count })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelectStep(step.key)
                }
              }}
              className="cursor-pointer focus:outline-none"
            >
              <path
                d={trapezoid(top, bottom, y, ROW_H)}
                fill={filled}
                stroke="var(--background)"
                strokeWidth={1}
                opacity={isZero ? 0.45 : 1}
              />
              {/* Anel de seleção: contorno por fora, sem mudar a
                  geometria — deslocar o path faria o funil "pular". */}
              {isSelected ? (
                <path
                  d={trapezoid(top + 4, bottom + 4, y - 2, ROW_H + 4)}
                  fill="none"
                  stroke="var(--primary)"
                  strokeWidth={2}
                  strokeOpacity={0.9}
                />
              ) : null}

              <text
                x={VIEW_W / 2}
                y={y + ROW_H / 2 - 7}
                textAnchor="middle"
                className="fill-primary-foreground font-semibold tabular-nums"
                style={{ fontSize: 22 }}
              >
                {format.number(step.count)}
              </text>
              <text
                x={VIEW_W / 2}
                y={y + ROW_H / 2 + 14}
                textAnchor="middle"
                className="fill-primary-foreground/85"
                style={{ fontSize: 12 }}
              >
                {t(`label.${step.key}`)}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/**
 * Coluna à direita do funil: para cada transição, quantos avançaram e
 * quantos ficaram. É a leitura que a referência chama de "Desses 22,
 * 19 responderam (86%)".
 */
export function FunnelLegend({
  steps,
  onSelectStep,
}: {
  steps: InsightStep[]
  onSelectStep: (key: InsightStep['key']) => void
}) {
  const t = useTranslations('Dashboard.insights.funnel')
  const format = useFormatter()

  const percent = (value: number | null) =>
    value == null ? t('none') : format.number(value, { style: 'percent', maximumFractionDigits: 0 })

  return (
    <ol className="space-y-3">
      {steps.map((step, index) => {
        if (index === 0) {
          return (
            <li key={step.key} className="text-sm">
              <button
                type="button"
                onClick={() => onSelectStep(step.key)}
                className="text-left text-muted-foreground hover:text-foreground"
              >
                <span className="font-semibold tabular-nums text-foreground">
                  {format.number(step.count)}
                </span>{' '}
                {t('legendArrived')}
              </button>
            </li>
          )
        }

        const previous = steps[index - 1]
        const rate = conversion(previous.count, step.count)
        const dropped = Math.max(0, previous.count - step.count)

        // Os rótulos são frases nominais ("Receberam a 1ª mensagem",
        // "Viraram orçamento") — encaixadas depois de "145" elas
        // precisam de minúscula inicial, senão a legenda lê
        // "145 Receberam a 1ª mensagem".
        const stepLabel = t(`label.${step.key}`)
        const inlineLabel = stepLabel.charAt(0).toLowerCase() + stepLabel.slice(1)

        // Degrau anterior vazio: "Desses 0, 0 venda (—)" com selo verde
        // "Todos avançaram" é leitura falsa — não havia ninguém para
        // avançar. O degrau existe na escala, mas a explicação é que
        // não há base.
        const hasBase = previous.count > 0

        return (
          <li key={step.key} className="border-t border-border/60 pt-3 text-sm first:border-0">
            {hasBase ? (
              <>
                <p className="text-muted-foreground">
                  {/* "Receberam" é plural e não flexiona por número
                      dentro de uma frase nominal interpolada. Com 1, a
                      mesma frase usa o rótulo singular, que é uma chave
                      própria em cada idioma. */}
                  {t(step.count === 1 ? 'legendOfOne' : 'legendOf', {
                    total: format.number(previous.count),
                    count: format.number(step.count),
                    step: step.count === 1 ? t(`labelOne.${step.key}`) : inlineLabel,
                    percent: percent(rate),
                  })}
                </p>
                <button
                  type="button"
                  onClick={() => onSelectStep(step.key)}
                  className={cn(
                    'mt-1 flex items-center gap-1.5 text-xs transition-colors',
                    dropped > 0
                      ? 'text-muted-foreground hover:text-foreground'
                      : 'text-status-good hover:text-status-good/80',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      dropped > 0 ? 'bg-status-serious' : 'bg-status-good',
                    )}
                  />
                  {dropped > 0
                    ? t('legendDropped', { count: format.number(dropped) })
                    : t('legendAll')}
                </button>
              </>
            ) : (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
                {t('legendNoBase')}
              </p>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export { FUNNEL_STEPS }
