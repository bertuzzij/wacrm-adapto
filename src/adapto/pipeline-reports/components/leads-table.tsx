'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Clock,
  MessageSquare,
  RotateCcw,
  Archive,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { formatCurrency } from '@/lib/currency';
import {
  formatDateTimePt,
  formatDurationPt,
  isStuck,
  leadSituation,
  type LeadSituation,
} from '../rules';
import type { PipelineReportLead } from '../types';

const SITUATION_STYLE: Record<LeadSituation, string> = {
  open: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
  archived: 'border-primary/30 bg-primary/10 text-primary',
  won: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  lost: 'border-red-500/30 bg-red-500/10 text-red-400',
};

const SITUATION_ICON: Record<LeadSituation, React.ReactNode> = {
  open: <ArrowRightLeft className="h-3 w-3" />,
  archived: <Archive className="h-3 w-3" />,
  won: <Check className="h-3 w-3" />,
  lost: <X className="h-3 w-3" />,
};

interface LeadsTableProps {
  leads: PipelineReportLead[];
  timeZone: string;
  currency: string;
  /** Só agent+ reabre card; quem só lê vê a lista sem os botões. */
  canMutate: boolean;
  busyDealId: string | null;
  onReopen: (lead: PipelineReportLead) => void;
  onArchive: (lead: PipelineReportLead) => void;
}

/**
 * Lista detalhada — "os registros ficam no relatório".
 *
 * A coluna que importa é "Na etapa": para quem está no quadro é o
 * tempo corrente; para quem saiu é o tempo congelado no instante em
 * que saiu. As duas leituras são diferentes e o subtítulo explica
 * qual é qual, em vez de esconder a diferença.
 */
export function LeadsTable({
  leads,
  timeZone,
  currency,
  canMutate,
  busyDealId,
  onReopen,
  onArchive,
}: LeadsTableProps) {
  const t = useTranslations('PipelineReports.leads');

  if (leads.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border py-10 text-center text-sm text-muted-foreground">
        {t('empty')}
      </p>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card/60">
      <Table>
        <TableHeader>
          <TableRow className="border-border hover:bg-transparent">
            <TableHead className="min-w-[200px]">{t('lead')}</TableHead>
            <TableHead className="min-w-[140px]">{t('stage')}</TableHead>
            <TableHead className="w-28 text-right">{t('inStage')}</TableHead>
            <TableHead className="w-28 text-right">{t('inPipeline')}</TableHead>
            <TableHead className="w-32">{t('enteredStage')}</TableHead>
            <TableHead className="w-28">{t('situationColumn')}</TableHead>
            <TableHead className="w-[132px] text-right">{t('actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {leads.map((lead) => {
            const situation = leadSituation(lead);
            const stuck = isStuck(lead);
            const busy = busyDealId === lead.dealId;
            const value = Number(lead.value ?? 0);

            return (
              <TableRow key={lead.dealId} className="border-border/60">
                <TableCell>
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {lead.title}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {[lead.contactName, lead.contactPhone]
                        .filter(Boolean)
                        .join(' · ') || t('noContact')}
                    </p>
                  </div>
                </TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
                    <span
                      aria-hidden
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: lead.stageColor ?? '#94a3b8' }}
                    />
                    {lead.stageName ?? '—'}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1',
                      stuck ? 'font-medium text-amber-400' : 'text-foreground',
                    )}
                    title={
                      situation === 'open' ? t('inStageLive') : t('inStageFrozen')
                    }
                  >
                    {stuck && <AlertTriangle className="h-3 w-3" aria-hidden />}
                    {formatDurationPt(lead.secondsInStage)}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" aria-hidden />
                    {formatDurationPt(lead.secondsInPipeline)}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {formatDateTimePt(lead.stageEnteredAt, timeZone)}
                </TableCell>
                <TableCell>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                      SITUATION_STYLE[situation],
                    )}
                  >
                    {SITUATION_ICON[situation]}
                    {t(`situation.${situation}`)}
                  </span>
                  {value > 0 && (
                    <p className="mt-1 text-[10px] tabular-nums text-muted-foreground">
                      {formatCurrency(value, lead.currency ?? currency)}
                    </p>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1">
                    {lead.conversationId && (
                      <Link
                        href={`/inbox?c=${lead.conversationId}`}
                        title={t('openChat')}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                      </Link>
                    )}
                    {canMutate && situation === 'archived' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 text-[11px] text-primary hover:bg-primary/10"
                        onClick={() => onReopen(lead)}
                        disabled={busy}
                      >
                        <RotateCcw className="mr-1 h-3 w-3" />
                        {t('reopen')}
                      </Button>
                    )}
                    {canMutate && situation === 'open' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 text-[11px] text-muted-foreground hover:bg-muted"
                        onClick={() => onArchive(lead)}
                        disabled={busy}
                      >
                        <Archive className="mr-1 h-3 w-3" />
                        {t('archive')}
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
