/**
 * Regras puras do relatório do pipeline.
 *
 * Sem I/O, sem React, sem Supabase — tudo aqui é testável offline.
 * Os componentes desenham; este módulo decide o que está "parado",
 * como formatar duração e o que entra no CSV.
 */

import type { PipelineReportLead } from './types';

// ============================================================
// PERÍODO
// ============================================================

export const REPORT_RANGES = [1, 7, 30, 90] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

export function isReportRange(value: unknown): value is ReportRange {
  return (
    typeof value === 'number' &&
    (REPORT_RANGES as readonly number[]).includes(value)
  );
}

/**
 * Converte o range em janela absoluta. O fim é "agora" e não a meia-
 * noite: o relatório é operacional, e o operador abre para ver o que
 * aconteceu ATÉ este minuto, não até ontem 23:59.
 */
export function resolveRangeWindow(
  range: ReportRange,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const from = new Date(now.getTime() - range * 24 * 60 * 60 * 1000);
  return { from, to: now };
}

// ============================================================
// DURAÇÃO
// ============================================================

export interface DurationParts {
  days: number;
  hours: number;
  minutes: number;
  /** Menos de um minuto — a tela mostra "<1 min", não "0 min". */
  lessThanMinute: boolean;
}

export function splitSeconds(seconds: number | null | undefined): DurationParts {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) {
    return { days: 0, hours: 0, minutes: 0, lessThanMinute: false };
  }
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return {
    days,
    hours,
    minutes,
    lessThanMinute: total < 60,
  };
}

/**
 * Formata uma duração em português curto, sem ICU, para uso em CSV e
 * em qualquer lugar fora do React. A UI usa o mesmo componente com
 * a tradução do dicionário.
 */
export function formatDurationPt(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const { days, hours, minutes, lessThanMinute } = splitSeconds(seconds);
  if (lessThanMinute) return '<1 min';
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes} min`;
}

// ============================================================
// SITUAÇÃO E "PARADO"
// ============================================================

export type LeadSituation = 'open' | 'archived' | 'won' | 'lost';

export function leadSituation(lead: PipelineReportLead): LeadSituation {
  if (lead.archivedAt) return 'archived';
  if (lead.status === 'won') return 'won';
  if (lead.status === 'lost') return 'lost';
  return 'open';
}

/**
 * Um card no quadro conta como "parado" quando está na etapa há mais
 * tempo do que o limiar configurado. O limiar padrão é 24h porque é o
 * que o operador descreveu ("no dia seguinte");
 *
 * Só se aplica a card vivo: arquivado/ganho/perdido já saiu do fluxo.
 */
export const STUCK_AFTER_SECONDS = 24 * 60 * 60;

export function isStuck(
  lead: PipelineReportLead,
  thresholdSeconds: number = STUCK_AFTER_SECONDS,
): boolean {
  if (leadSituation(lead) !== 'open') return false;
  return lead.secondsInStage >= thresholdSeconds;
}

// ============================================================
// FILTRO DA LISTA
// ============================================================

export type LeadListFilter = 'board' | 'attended' | 'all';

export function filterLeads(
  leads: readonly PipelineReportLead[],
  filter: LeadListFilter,
): PipelineReportLead[] {
  if (filter === 'all') return [...leads];
  if (filter === 'board') return leads.filter((l) => leadSituation(l) === 'open');
  return leads.filter((l) => leadSituation(l) === 'archived');
}

export function searchLeads(
  leads: readonly PipelineReportLead[],
  query: string,
): PipelineReportLead[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...leads];
  return leads.filter((lead) => {
    const haystack = [
      lead.title,
      lead.contactName,
      lead.contactPhone,
      lead.assigneeName,
      lead.stageName,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

// ============================================================
// CSV
// ============================================================

export const REPORT_CSV_HEADERS = [
  'lead',
  'contato',
  'telefone',
  'etapa',
  'situacao',
  'responsavel',
  'valor',
  'moeda',
  'entrou_no_pipeline',
  'entrou_na_etapa',
  'tempo_na_etapa',
  'tempo_no_pipeline',
  'arquivado_em',
  'fechado_em',
] as const;

/**
 * ISO → "dd/mm/aaaa hh:mm" no fuso informado. Datas inválidas e nulas
 * viram célula vazia; nunca "Invalid Date" na planilha do operador.
 */
export function formatDateTimePt(
  iso: string | null | undefined,
  timeZone: string,
): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

const SITUATION_LABELS_PT: Record<LeadSituation, string> = {
  open: 'No quadro',
  archived: 'Atendido',
  won: 'Ganho',
  lost: 'Perdido',
};

export function situationLabelPt(situation: LeadSituation): string {
  return SITUATION_LABELS_PT[situation];
}

function escapeCsvCell(value: string): string {
  const normalized = value.replace(/\r?\n/g, ' ').trim();
  if (normalized === '') return '';
  if (/[",]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

/**
 * CSV com BOM UTF-8 e CRLF (mesmo contrato de
 * `src/adapto/contacts/contacts-csv.ts`): abre certo no Excel e não
 * perde acento.
 */
export function buildReportCsv(
  leads: readonly PipelineReportLead[],
  timeZone: string,
): string {
  const BOM = String.fromCharCode(0xfeff);
  const header = REPORT_CSV_HEADERS.join(',');
  const rows = leads.map((lead) => {
    const situation = leadSituation(lead);
    return [
      lead.title,
      lead.contactName ?? '',
      lead.contactPhone ?? '',
      lead.stageName ?? '',
      situationLabelPt(situation),
      lead.assigneeName ?? '',
      String(Number(lead.value ?? 0).toFixed(2)).replace('.', ','),
      lead.currency ?? '',
      formatDateTimePt(lead.pipelineEnteredAt, timeZone),
      formatDateTimePt(lead.stageEnteredAt, timeZone),
      formatDurationPt(lead.secondsInStage),
      formatDurationPt(lead.secondsInPipeline),
      formatDateTimePt(lead.archivedAt, timeZone),
      formatDateTimePt(lead.closedAt, timeZone),
    ]
      .map((cell) => escapeCsvCell(String(cell)))
      .join(',');
  });
  return `${BOM}${[header, ...rows].join('\r\n')}\r\n`;
}

export function buildReportFilename(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `relatorio-pipeline-${yyyy}-${mm}-${dd}.csv`;
}
