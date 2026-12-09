import type { SupabaseClient } from '@supabase/supabase-js';
import type { PipelineReport } from './types';

export interface LoadReportArgs {
  pipelineId?: string | null;
  range: number;
  /** null = janela do range (fim "agora"). */
  from?: string | null;
  to?: string | null;
  tz: string;
}

export interface PipelineOption {
  id: string;
  name: string;
  auto_archive_after_hours: number | null;
  auto_archive_stage_id: string | null;
}

/**
 * Carrega a lista de pipelines da conta para o seletor do relatório.
 * Lê direto de `pipelines` (a RLS já limita à conta do usuário).
 */
export async function loadPipelineOptions(
  db: SupabaseClient,
): Promise<PipelineOption[]> {
  const { data, error } = await db
    .from('pipelines')
    .select('id, name, auto_archive_after_hours, auto_archive_stage_id')
    .order('created_at');

  if (error) throw new Error(error.message);
  return (data ?? []) as PipelineOption[];
}

/**
 * Chama a RPC que desenha o relatório. O servidor resolve a conta
 * pelo `auth.uid()` — o cliente nunca manda `account_id`.
 */
export async function loadPipelineReport(
  db: SupabaseClient,
  args: LoadReportArgs,
): Promise<PipelineReport> {
  const to = args.to ? new Date(args.to) : new Date();
  const from = args.from
    ? new Date(args.from)
    : new Date(to.getTime() - args.range * 24 * 60 * 60 * 1000);

  const { data, error } = await db.rpc('adapto_pipeline_report', {
    p_pipeline_id: args.pipelineId ?? null,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    p_tz: args.tz,
  });

  if (error) throw new Error(error.message);
  if (!data) throw new Error('empty report');

  return data as PipelineReport;
}

export async function archiveDeal(
  db: SupabaseClient,
  dealId: string,
): Promise<boolean> {
  const { data, error } = await db.rpc('adapto_archive_deal', {
    p_deal_id: dealId,
  });
  if (error) throw new Error(error.message);
  return Boolean(data);
}

export async function reopenDeal(
  db: SupabaseClient,
  dealId: string,
  stageId?: string | null,
): Promise<boolean> {
  const { data, error } = await db.rpc('adapto_reopen_deal', {
    p_deal_id: dealId,
    p_stage_id: stageId ?? null,
  });
  if (error) throw new Error(error.message);
  return Boolean(data);
}
