'use client';

import { useTranslations } from 'next-intl';
import {
  ArrowDownToLine,
  Banknote,
  CheckCircle2,
  Clock,
  Inbox,
  Timer,
  XCircle,
} from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { formatDurationPt } from '../rules';
import type { PipelineReportSummary } from '../types';

/**
 * Faixa de KPIs do topo do relatório.
 *
 * A escolha de quais números aparecem foi feita com o operador: ele
 * quer (a) ver o quadro como está agora, (b) ver o que saiu no
 * período e (c) quanto tempo o lead leva até ser atendido.
 */
export function ReportMetrics({
  summary,
  currency,
}: {
  summary: PipelineReportSummary;
  currency: string;
}) {
  const t = useTranslations('PipelineReports.metrics');

  return (
    <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-border bg-card/60 p-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
      <Metric
        icon={<Inbox className="h-4 w-4 text-blue-400" />}
        label={t('inProgress')}
        value={String(summary.inProgress)}
        hint={t('inProgressHint')}
      />
      <Metric
        icon={<ArrowDownToLine className="h-4 w-4 text-purple-400" />}
        label={t('entered')}
        value={String(summary.entered)}
        hint={t('enteredHint')}
      />
      <Metric
        icon={<CheckCircle2 className="h-4 w-4 text-emerald-400" />}
        label={t('attended')}
        value={String(summary.attended)}
        hint={t('attendedHint')}
      />
      <Metric
        icon={<Timer className="h-4 w-4 text-amber-400" />}
        label={t('avgToAttend')}
        value={formatDurationPt(summary.avgSecondsToAttend)}
        hint={t('avgToAttendHint')}
      />
      <Metric
        icon={<Clock className="h-4 w-4 text-muted-foreground" />}
        label={t('exited')}
        value={String(summary.exited)}
        hint={t('exitedHint')}
      />
      <Metric
        icon={<Banknote className="h-4 w-4 text-primary" />}
        label={t('wonValue')}
        value={formatCurrency(summary.wonValue, currency)}
        hint={t('wonValueHint', { count: summary.won })}
      />
      <Metric
        icon={<XCircle className="h-4 w-4 text-red-400" />}
        label={t('lost')}
        value={String(summary.lost)}
        hint={t('lostHint')}
      />
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <p className="mt-1 text-base font-semibold text-foreground">{value}</p>
      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}
