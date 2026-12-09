'use client';

import { useTranslations } from 'next-intl';
import { Trophy } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDurationPt } from '../rules';
import type { PipelineReportAgent } from '../types';

/**
 * Ranking por atendente.
 *
 * "Atendeu" aqui é o card ARQUIVADO com esse responsável — o mesmo
 * critério do KPI. Ganho conta separado porque ganhar e atender são
 * coisas diferentes: quem só atende passou o lead adiante.
 *
 * Se a maior parte dos cards estiver sem responsável, o ranking
 * mostra isso explicitamente (linha "Sem responsável") em vez de
 * esconder a informação — um ranking que ignora metade dos cards
 * mente por omissão.
 */
export function AgentsTable({ agents }: { agents: PipelineReportAgent[] }) {
  const t = useTranslations('PipelineReports.agents');

  if (agents.length === 0) {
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
            <TableHead className="min-w-[180px]">{t('agent')}</TableHead>
            <TableHead className="w-24 text-right">{t('deals')}</TableHead>
            <TableHead className="w-24 text-right">{t('attended')}</TableHead>
            <TableHead className="w-20 text-right">{t('won')}</TableHead>
            <TableHead className="w-32 text-right">{t('avgTime')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agents.map((agent, index) => (
            <TableRow key={agent.id} className="border-border/60">
              <TableCell>
                <span className="inline-flex items-center gap-2 font-medium text-foreground">
                  {index === 0 && (
                    <Trophy className="h-3.5 w-3.5 text-amber-400" aria-hidden />
                  )}
                  {agent.name}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground">
                {agent.deals}
              </TableCell>
              <TableCell className="text-right tabular-nums text-foreground">
                {agent.attended}
              </TableCell>
              <TableCell className="text-right tabular-nums text-emerald-400">
                {agent.won}
              </TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground">
                {agent.avgSeconds != null ? formatDurationPt(agent.avgSeconds) : '—'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
