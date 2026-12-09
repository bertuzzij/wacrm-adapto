import { runArchiveSweep } from './archive';

const DEFAULT_TICK_MS = 5 * 60_000;
const MIN_TICK_MS = 60_000;
const INITIAL_DELAY_MS = 20_000;

declare global {
  var __adaptoPipelineArchiveSchedulerStarted: boolean | undefined;
}

function resolveTickIntervalMs(): number {
  const raw = Number(process.env.PIPELINE_ARCHIVE_TICK_MS);
  if (Number.isFinite(raw) && raw >= MIN_TICK_MS) {
    return Math.floor(raw);
  }
  return DEFAULT_TICK_MS;
}

/**
 * O mesmo conjunto de guardas da Agenda
 * (`src/adapto/agenda/server/scheduler.ts`): nada roda em teste, nada
 * roda durante o `next build`, nada roda sem service-role.
 */
function shouldRunScheduler(): boolean {
  if (process.env.PIPELINE_ARCHIVE_SCHEDULER_DISABLED === 'true') return false;
  if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
    return false;
  }
  if (process.env.NEXT_PHASE === 'phase-production-build') return false;
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY
  ) {
    return false;
  }
  return true;
}

/**
 * Inicia o loop em processo que limpa a etapa "Atendidos".
 *
 * Em Docker (standalone `next start`) o servidor fica residente, então
 * não é preciso cron externo. Com várias instâncias, o `archived_at IS
 * NULL` no predicado torna a operação idempotente: quem chegar segundo
 * não encontra mais nada para arquivar.
 */
export function startPipelineArchiveScheduler(): void {
  if (globalThis.__adaptoPipelineArchiveSchedulerStarted) return;
  if (!shouldRunScheduler()) return;

  globalThis.__adaptoPipelineArchiveSchedulerStarted = true;
  const intervalMs = resolveTickIntervalMs();

  const runSafe = async () => {
    try {
      const summary = await runArchiveSweep();
      if (summary.archived > 0 || summary.errors.length > 0) {
        console.log('[pipeline-reports] sweep:', JSON.stringify(summary));
      }
    } catch (err) {
      console.error(
        '[pipeline-reports] sweep failed:',
        err instanceof Error ? err.message : err,
      );
    }
  };

  setTimeout(runSafe, INITIAL_DELAY_MS);
  setInterval(runSafe, intervalMs);
}
