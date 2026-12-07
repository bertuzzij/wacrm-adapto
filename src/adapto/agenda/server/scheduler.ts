import { runAgendaTick } from "./dispatcher";

const DEFAULT_TICK_MS = 30_000;
const MIN_TICK_MS = 10_000;
const INITIAL_DELAY_MS = 5_000;

declare global {
  var __adaptoAgendaSchedulerStarted: boolean | undefined;
}

function resolveTickIntervalMs(): number {
  const raw = Number(process.env.AGENDA_TICK_INTERVAL_MS);
  if (Number.isFinite(raw) && raw >= MIN_TICK_MS) {
    return Math.floor(raw);
  }
  return DEFAULT_TICK_MS;
}

function shouldRunScheduler(): boolean {
  if (process.env.AGENDA_SCHEDULER_DISABLED === "true") return false;
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return false;
  }
  // Durante `next build`, NEXT_PHASE vale `phase-production-build`.
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return false;
  }
  return true;
}

/**
 * Inicia o disparador em processo da Agenda (mensagens agendadas + lembretes).
 *
 * Em ambiente self-hosted Docker (`next start` standalone), o servidor Node
 * fica residente — este loop garante disparo automático a cada 30s sem exigir
 * cron externo. Caso várias instâncias rodem em paralelo, o claim atômico no
 * Postgres garante que cada envio ocorra exatamente uma vez.
 */
export function startAgendaScheduler(): void {
  if (globalThis.__adaptoAgendaSchedulerStarted) return;
  if (!shouldRunScheduler()) return;

  globalThis.__adaptoAgendaSchedulerStarted = true;
  const intervalMs = resolveTickIntervalMs();

  const runSafe = async () => {
    try {
      const summary = await runAgendaTick();
      const totalActions =
        summary.messagesSent +
        summary.messagesFailed +
        summary.teamRemindersSent +
        summary.whatsappRemindersSent +
        summary.whatsappRemindersFailed +
        summary.taskRemindersSent;
      if (totalActions > 0) {
        console.log("[agenda-scheduler] tick:", JSON.stringify(summary));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[agenda-scheduler] erro no tick:", msg);
    }
  };

  const initialTimer = setTimeout(() => {
    void runSafe();
  }, INITIAL_DELAY_MS);
  initialTimer.unref?.();

  const intervalTimer = setInterval(() => {
    void runSafe();
  }, intervalMs);
  intervalTimer.unref?.();

  console.log(
    `[agenda-scheduler] ativo (intervalo=${Math.round(intervalMs / 1000)}s)`,
  );
}
