'use client';

import { useTranslations } from 'next-intl';
import { AlertTriangle, ArrowRight, Users } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { formatDurationPt } from '../rules';
import type { PipelineReportStage } from '../types';

/**
 * Volume e tempo por etapa — a resposta a "quanto tempo um lead fica
 * em Em atendimento".
 *
 * Duas colunas de tempo, de propósito:
 *   * "Tempo médio" olha quem JÁ saiu da etapa no período — é a média
 *     honesta de permanência.
 *   * "Agora" olha quem está parado na etapa neste instante — é a fila
 *     operacional. Sem amostra, mostra "—", nunca "0 min" (medir zero
 *     é diferente de não ter medido).
 */
export function StageTable({
  stages,
  archiveStageId,
}: {
  stages: PipelineReportStage[];
  archiveStageId: string | null;
}) {
  const t = useTranslations('PipelineReports.stages');

  if (stages.length === 0) {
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
            <TableHead className="min-w-[180px]">{t('stage')}</TableHead>
            <TableHead className="w-20 text-right">{t('now')}</TableHead>
            <TableHead className="w-24 text-right">{t('entered')}</TableHead>
            <TableHead className="w-24 text-right">{t('exited')}</TableHead>
            <TableHead className="w-28 text-right">{t('avgTime')}</TableHead>
            <TableHead className="w-28 text-right">{t('medianTime')}</TableHead>
            <TableHead className="w-28 text-right">{t('openWaiting')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {stages.map((stage) => {
            const isArchiveStage = stage.id === archiveStageId;
            const isCongested = stage.oldestOpenSeconds != null && stage.oldestOpenSeconds > 86400;
            return (
              <TableRow key={stage.id} className="border-border/60">
                <TableCell>
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: stage.color }}
                    />
                    <span className="font-medium text-foreground">{stage.name}</span>
                    {isArchiveStage && (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                        {t('archiveStageBadge')}
                      </span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums text-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Users className="h-3 w-3 text-muted-foreground" aria-hidden />
                    {stage.inProgress}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {stage.entered}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  <span className="inline-flex items-center gap-0.5">
                    <ArrowRight className="h-3 w-3" aria-hidden />
                    {stage.exited}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums text-foreground">
                  {stage.sampleSize > 0 ? (
                    formatDurationPt(stage.avgSeconds)
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {stage.sampleSize > 0 ? formatDurationPt(stage.medianSeconds) : '—'}
                </TableCell>
                <TableCell
                  className={cn(
                    'text-right tabular-nums',
                    isCongested ? 'font-medium text-amber-400' : 'text-muted-foreground',
                  )}
                  title={
                    stage.oldestOpenSeconds != null
                      ? t('oldestHint', {
                          duration: formatDurationPt(stage.oldestOpenSeconds),
                        })
                      : undefined
                  }
                >
                  {stage.openAvgSeconds != null ? (
                    <span className="inline-flex items-center gap-1">
                      {isCongested && (
                        <AlertTriangle className="h-3 w-3" aria-hidden />
                      )}
                      {formatDurationPt(stage.openAvgSeconds)}
                    </span>
                  ) : (
                    '—'
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
