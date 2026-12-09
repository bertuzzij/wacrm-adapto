import { supabaseAdmin } from '@/lib/automations/admin-client';

/**
 * Varredura de auto-arquivamento do pipeline.
 *
 * POR QUE EXISTE NO SERVIDOR (e não só no SQL): a RPC
 * `adapto_archive_stale_deals` só arquiva a conta que receber como
 * argumento. Alguém precisa listar as contas com a regra ligada e
 * chamar a função. O loop mora aqui, no processo do Next
 * (`src/instrumentation.ts`), do mesmo jeito que a Agenda.
 *
 * POR QUE NÃO É SÓ "arquivar tudo o que está em Atendidos": a regra é
 * por pipeline (`auto_archive_after_hours` + `auto_archive_stage_id`) e
 * o relógio é o último evento de ENTRADA na etapa, não `updated_at`.
 * Isso está no SQL — aqui só decidimos QUANDO chamar.
 *
 * Frequência: o piso de tempo bom para o operador é "some de manhã".
 * Rodar a cada 5 minutos é barato (uma consulta às contas configuradas
 * + uma RPC por conta) e mantém o Kanban coerente sem esperar o dia
 * virar. O "dia vira" é resolvido pela regra em horas configurada
 * (padrão sugerido na UI: 12h, que limpa de madrugada para quem
 * atende de manhã).
 */

export interface ArchiveSweepSummary {
  accountsChecked: number;
  accountsWithRule: number;
  archived: number;
  errors: string[];
}

type ConfiguredPipeline = {
  account_id: string;
  auto_archive_after_hours: number | null;
  auto_archive_stage_id: string | null;
};

/**
 * Executa uma passada. Nunca lança: o chamador é um loop de fundo e
 * um erro numa conta não pode derrubar a varredura das outras.
 */
export async function runArchiveSweep(): Promise<ArchiveSweepSummary> {
  const summary: ArchiveSweepSummary = {
    accountsChecked: 0,
    accountsWithRule: 0,
    archived: 0,
    errors: [],
  };

  let db;
  try {
    db = supabaseAdmin();
  } catch (err) {
    summary.errors.push(
      `admin client unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return summary;
  }

  const { data, error } = await db
    .from('pipelines')
    .select('account_id, auto_archive_after_hours, auto_archive_stage_id')
    .not('auto_archive_after_hours', 'is', null)
    .not('auto_archive_stage_id', 'is', null);

  if (error) {
    summary.errors.push(`load pipelines: ${error.message}`);
    return summary;
  }

  const byAccount = new Map<string, ConfiguredPipeline[]>();
  for (const row of (data ?? []) as ConfiguredPipeline[]) {
    if (!row.account_id) continue;
    const list = byAccount.get(row.account_id) ?? [];
    list.push(row);
    byAccount.set(row.account_id, list);
  }

  summary.accountsChecked = byAccount.size;
  summary.accountsWithRule = byAccount.size;

  for (const accountId of byAccount.keys()) {
    const { data: archived, error: rpcError } = await db.rpc(
      'adapto_archive_stale_deals',
      { p_account_id: accountId },
    );

    if (rpcError) {
      summary.errors.push(`${accountId}: ${rpcError.message}`);
      continue;
    }

    const count = typeof archived === 'number' ? archived : 0;
    summary.archived += count;
    if (count > 0) {
      console.log(
        `[pipeline-reports] auto-archived ${count} deal(s) for account ${accountId}`,
      );
    }
  }

  return summary;
}
