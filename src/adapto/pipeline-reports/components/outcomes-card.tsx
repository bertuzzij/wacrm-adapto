'use client';

import { useTranslations } from 'next-intl';
import { ArrowUpRight, Check, Clock3, X } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import type { PipelineReportOutcomes } from '../types';

/**
 * Desfecho dos leads no período.
 *
 * A barra proporcional existe porque os quatro números só fazem
 * sentido juntos: "12 atendidos" não diz nada se 40 também foram
 * perdidos. A barra soma o total e cada segmento é a fração dele.
 */
export function OutcomesCard({
  outcomes,
  currency,
}: {
  outcomes: PipelineReportOutcomes;
  currency: string;
}) {
  const t = useTranslations('PipelineReports.outcomes');

  const total =
    outcomes.won + outcomes.lost + outcomes.archived + outcomes.open;
  const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0);

  const segments = [
    { key: 'won', value: outcomes.won, className: 'bg-emerald-500' },
    { key: 'archived', value: outcomes.archived, className: 'bg-primary' },
    { key: 'lost', value: outcomes.lost, className: 'bg-red-500' },
    { key: 'open', value: outcomes.open, className: 'bg-muted-foreground/40' },
  ] as const;

  return (
    <div className="rounded-xl border border-border bg-card/60 p-4">
      <h3 className="text-sm font-semibold text-foreground">{t('title')}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">{t('description')}</p>

      {total > 0 ? (
        <div
          className="mt-3 flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
          role="img"
          aria-label={t('barLabel', {
            won: outcomes.won,
            archived: outcomes.archived,
            lost: outcomes.lost,
            open: outcomes.open,
          })}
        >
          {segments.map((segment) =>
            segment.value > 0 ? (
              <span
                key={segment.key}
                className={segment.className}
                style={{ width: `${pct(segment.value)}%` }}
              />
            ) : null,
          )}
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">{t('empty')}</p>
      )}

      <ul className="mt-4 space-y-2">
        <Row
          icon={<Check className="h-3.5 w-3.5 text-emerald-400" />}
          label={t('won')}
          value={String(outcomes.won)}
          secondary={formatCurrency(outcomes.wonValue, currency)}
          swatch="bg-emerald-500"
        />
        <Row
          icon={<Clock3 className="h-3.5 w-3.5 text-primary" />}
          label={t('archived')}
          value={String(outcomes.archived)}
          secondary={t('archivedHint')}
          swatch="bg-primary"
        />
        <Row
          icon={<X className="h-3.5 w-3.5 text-red-400" />}
          label={t('lost')}
          value={String(outcomes.lost)}
          secondary={formatCurrency(outcomes.lostValue, currency)}
          swatch="bg-red-500"
        />
        <Row
          icon={<ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground" />}
          label={t('open')}
          value={String(outcomes.open)}
          secondary={t('openHint')}
          swatch="bg-muted-foreground/40"
        />
      </ul>
    </div>
  );
}

function Row({
  icon,
  label,
  value,
  secondary,
  swatch,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  secondary: string;
  swatch: string;
}) {
  return (
    <li className="flex items-center gap-2 text-sm">
      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${swatch}`} />
      {icon}
      <span className="flex-1 text-foreground">{label}</span>
      <span className="text-xs text-muted-foreground">{secondary}</span>
      <span className="w-8 text-right font-semibold tabular-nums text-foreground">
        {value}
      </span>
    </li>
  );
}
