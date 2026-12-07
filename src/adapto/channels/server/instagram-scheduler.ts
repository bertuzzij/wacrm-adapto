// ============================================================
// Scheduler em background do canal Instagram (server-side).
//
// Roda silenciosamente no processo Node (mesmo padrão da Agenda
// em src/adapto/agenda/server/scheduler.ts):
//   - DMs: a cada 30s (usando delta por `updated_time`, ~1 call
//     quando não há novidade)
//   - Comentários: a cada 5 min
//
// Como a UI escuta Supabase Realtime nas tabelas `adapto_instagram_*`,
// novas mensagens e comentários aparecem ao vivo sem recarregar
// nem exibir indicadores de loading na página.
// ============================================================

import { supabaseAdmin } from '@/lib/flows/admin-client';
import type { ChannelConnection } from '../types';
import { isComposioConfigured } from './composio';
import { syncInstagramAccount } from './instagram-sync';

const DEFAULT_DM_INTERVAL_MS = 30_000;
const MIN_DM_INTERVAL_MS = 15_000;
const DEFAULT_COMMENTS_INTERVAL_MS = 5 * 60_000;
const INITIAL_DELAY_MS = 12_000;

declare global {
  var __adaptoInstagramSchedulerStarted: boolean | undefined;
}

const lastCommentsSyncByAccount = new Map<string, number>();
let tickInFlight = false;

function resolveDmIntervalMs(): number {
  const raw = Number(process.env.INSTAGRAM_DM_SYNC_INTERVAL_MS);
  if (Number.isFinite(raw) && raw >= MIN_DM_INTERVAL_MS) {
    return Math.floor(raw);
  }
  return DEFAULT_DM_INTERVAL_MS;
}

function resolveCommentsIntervalMs(): number {
  const raw = Number(process.env.INSTAGRAM_COMMENTS_SYNC_INTERVAL_MS);
  if (Number.isFinite(raw) && raw >= 60_000) {
    return Math.floor(raw);
  }
  return DEFAULT_COMMENTS_INTERVAL_MS;
}

function shouldRunInstagramScheduler(): boolean {
  if (process.env.INSTAGRAM_SYNC_DISABLED === 'true') return false;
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
  if (!isComposioConfigured()) return false;
  return true;
}

async function runInstagramSyncTick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;

  try {
    const db = supabaseAdmin();
    const { data: connections, error } = await db
      .from('adapto_channel_connections')
      .select('*')
      .eq('channel', 'instagram')
      .eq('provider', 'composio')
      .eq('status', 'connected');

    if (error || !connections || connections.length === 0) {
      return;
    }

    const now = Date.now();
    const commentsInterval = resolveCommentsIntervalMs();

    for (const row of connections as ChannelConnection[]) {
      const lastComments = lastCommentsSyncByAccount.get(row.account_id) ?? 0;
      const shouldSyncComments = now - lastComments >= commentsInterval;
      const scope = shouldSyncComments ? 'all' : 'dms';

      try {
        const res = await syncInstagramAccount(db, row, {
          scope,
          forceFullMessages: false,
        });

        if (shouldSyncComments) {
          lastCommentsSyncByAccount.set(row.account_id, now);
        }

        if (res.messagesInserted > 0 || res.commentsSynced > 0) {
          console.log(
            `[instagram-scheduler] @${row.username || row.account_id}: +${res.messagesInserted} DM(s), +${res.commentsSynced} comentário(s)`,
          );
        }
      } catch (err) {
        console.warn(
          `[instagram-scheduler] falha na conta ${row.account_id}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  } finally {
    tickInFlight = false;
  }
}

export function startInstagramScheduler(): void {
  if (globalThis.__adaptoInstagramSchedulerStarted) return;
  if (!shouldRunInstagramScheduler()) return;

  globalThis.__adaptoInstagramSchedulerStarted = true;
  const dmIntervalMs = resolveDmIntervalMs();

  const initialTimer = setTimeout(() => {
    void runInstagramSyncTick();
  }, INITIAL_DELAY_MS);
  initialTimer.unref?.();

  const intervalTimer = setInterval(() => {
    void runInstagramSyncTick();
  }, dmIntervalMs);
  intervalTimer.unref?.();

  console.log(
    `[instagram-scheduler] ativo (DMs=${Math.round(dmIntervalMs / 1000)}s, comentários=${Math.round(resolveCommentsIntervalMs() / 60_000)}min)`,
  );
}
