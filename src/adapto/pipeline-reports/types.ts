// ============================================================
// Relatórios do pipeline — formato exato devolvido por
// `public.adapto_pipeline_report` (migration 097).
//
// O RPC devolve JSONB com chaves em camelCase. Manter o espelho
// aqui (em vez de `any`) é o que faz o `typecheck` pegar um campo
// renomeado no SQL antes de a tela renderizar `undefined`.
// ============================================================

export type PipelineReportLeadStatus = 'open' | 'won' | 'lost';

/** Uma linha da lista detalhada (aba "Leads"). */
export interface PipelineReportLead {
  dealId: string;
  title: string;
  value: number;
  currency: string | null;
  status: PipelineReportLeadStatus;
  archivedAt: string | null;
  closedAt: string | null;
  pipelineId: string;
  stageId: string;
  stageName: string | null;
  stageColor: string | null;
  contactId: string | null;
  contactName: string | null;
  contactPhone: string | null;
  assignedTo: string | null;
  assigneeName: string | null;
  conversationId: string | null;
  pipelineEnteredAt: string;
  stageEnteredAt: string;
  secondsInStage: number;
  secondsInPipeline: number;
  sortAt: string | null;
}

export interface PipelineReportStage {
  id: string;
  name: string;
  color: string;
  position: number;
  /** Entraram nesta etapa dentro do período. */
  entered: number;
  /** Saíram desta etapa dentro do período. */
  exited: number;
  /** Cards parados nesta etapa agora (não arquivados, status open). */
  inProgress: number;
  /** Permanência média de quem JÁ saiu da etapa no período. */
  avgSeconds: number | null;
  medianSeconds: number | null;
  /** Quantas permanências entraram na média acima (0 = sem amostra). */
  sampleSize: number;
  /** Tempo corrente médio de quem ainda está na etapa. */
  openAvgSeconds: number | null;
  /** Há quanto tempo o card mais antigo da etapa está parado. */
  oldestOpenSeconds: number | null;
}

export interface PipelineReportAgent {
  id: string;
  name: string;
  deals: number;
  attended: number;
  won: number;
  avgSeconds: number | null;
}

export interface PipelineReportSummary {
  entered: number;
  exited: number;
  inProgress: number;
  attended: number;
  won: number;
  lost: number;
  wonValue: number;
  avgSecondsToAttend: number | null;
  /** Etapa configurada como "atendidos" (limpeza diária), se houver. */
  archiveStageId: string | null;
}

export interface PipelineReportOutcomes {
  won: number;
  lost: number;
  archived: number;
  open: number;
  wonValue: number;
  lostValue: number;
}

export interface PipelineReportPeriod {
  from: string;
  to: string;
  tz: string;
}

export interface PipelineReport {
  period: PipelineReportPeriod;
  summary: PipelineReportSummary;
  stages: PipelineReportStage[];
  agents: PipelineReportAgent[];
  outcomes: PipelineReportOutcomes;
  leads: PipelineReportLead[];
}
