'use client';

import { useTranslations } from 'next-intl';
import { Archive, Info } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { PipelineStage } from '@/types';

/**
 * Regra de limpeza diária no modal de configurações do pipeline.
 *
 * O padrão é DESLIGADO e a UI diz isso com todas as letras: ligar
 * arquiva cards de verdade e tira eles do Kanban. Um pipeline que já
 * roda em produção (o caso do operador) não pode começar a esvaziar
 * sozinho porque alguém abriu a tela.
 *
 * O número é em HORAS, não "à meia-noite", por dois motivos:
 *   1. "no dia seguinte" depende do horário em que a equipe atende;
 *      quem trabalha até 22h precisa de 12h, não de "00:00".
 *   2. horas não exigem fuso nem cron: a varredura roda a cada 5
 *      minutos e compara com `now()`.
 */

export interface CleanupDraft {
  auto_archive_after_hours: number | null;
  auto_archive_stage_id: string | null;
}

export const DEFAULT_CLEANUP_HOURS = 12;

export function cleanupDraftFrom(pipeline: {
  auto_archive_after_hours?: number | null;
  auto_archive_stage_id?: string | null;
}): CleanupDraft {
  return {
    auto_archive_after_hours: pipeline.auto_archive_after_hours ?? null,
    auto_archive_stage_id: pipeline.auto_archive_stage_id ?? null,
  };
}

export function CleanupSettings({
  draft,
  onChange,
  stages,
}: {
  draft: CleanupDraft;
  onChange: (next: CleanupDraft) => void;
  stages: PipelineStage[];
}) {
  const t = useTranslations('PipelineReports.cleanup');
  const enabled =
    draft.auto_archive_after_hours != null &&
    draft.auto_archive_stage_id != null;

  // A etapa sugerida é a ÚLTIMA por posição — é a "Atendidos" no
  // funil do operador. Nunca marca sozinho: só preenche o seletor
  // quando a pessoa escolhe ligar.
  const suggestedStageId =
    draft.auto_archive_stage_id ??
    [...stages].sort((a, b) => b.position - a.position)[0]?.id ??
    '';

  function handleToggle(nextEnabled: boolean) {
    if (nextEnabled) {
      onChange({
        auto_archive_after_hours:
          draft.auto_archive_after_hours ?? DEFAULT_CLEANUP_HOURS,
        auto_archive_stage_id: suggestedStageId || null,
      });
    } else {
      onChange({ auto_archive_after_hours: null, auto_archive_stage_id: null });
    }
  }

  return (
    <div className="rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Archive className="h-3.5 w-3.5 text-primary" aria-hidden />
            {t('title')}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('description')}
          </p>
        </div>
        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => handleToggle(e.target.checked)}
            className="h-3.5 w-3.5 accent-primary"
          />
          {enabled ? t('on') : t('off')}
        </label>
      </div>

      {enabled && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t('stageLabel')}
            </Label>
            <select
              value={draft.auto_archive_stage_id ?? ''}
              onChange={(e) =>
                onChange({
                  ...draft,
                  auto_archive_stage_id: e.target.value || null,
                })
              }
              className="h-8 w-full rounded-lg border border-border bg-card px-2 text-sm text-foreground outline-none focus:border-primary"
            >
              {stages
                .slice()
                .sort((a, b) => a.position - b.position)
                .map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.name}
                  </option>
                ))}
            </select>
          </div>

          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t('hoursLabel')}
            </Label>
            <Input
              type="number"
              min={1}
              max={720}
              value={draft.auto_archive_after_hours ?? DEFAULT_CLEANUP_HOURS}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                onChange({
                  ...draft,
                  auto_archive_after_hours:
                    Number.isFinite(parsed) && parsed >= 1
                      ? Math.min(720, Math.floor(parsed))
                      : DEFAULT_CLEANUP_HOURS,
                });
              }}
              className="h-8 border-border bg-card text-sm text-foreground"
            />
          </div>

          <p className="sm:col-span-2 flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
            <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
            {t('hint', {
              stage:
                stages.find((s) => s.id === draft.auto_archive_stage_id)?.name ??
                '—',
              hours: draft.auto_archive_after_hours ?? DEFAULT_CLEANUP_HOURS,
            })}
          </p>
        </div>
      )}
    </div>
  );
}
