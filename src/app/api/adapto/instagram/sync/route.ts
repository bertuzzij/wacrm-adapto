import { NextResponse, type NextRequest } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  ComposioExecutionError,
  ComposioNotConfiguredError,
} from '@/adapto/channels/server/composio';
import {
  getInstagramConnection,
  syncInstagramAccount,
  syncSingleInstagramConversation,
} from '@/adapto/channels/server/instagram-sync';

const SYNC_COOLDOWN_MS = 8_000;
const lastSyncByAccount = new Map<string, number>();

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRole('agent');

    let scope: 'dms' | 'comments' | 'all' = 'all';
    let conversationId: string | null = null;
    let force = false;

    try {
      const body = (await request.json()) as {
        scope?: unknown;
        conversationId?: unknown;
        force?: unknown;
      };
      if (
        body?.scope === 'dms' ||
        body?.scope === 'comments' ||
        body?.scope === 'all'
      ) {
        scope = body.scope;
      }
      if (
        typeof body?.conversationId === 'string' &&
        body.conversationId.trim()
      ) {
        conversationId = body.conversationId.trim();
      }
      if (body?.force === true) {
        force = true;
      }
    } catch {
      // body opcional
    }

    const admin = supabaseAdmin();
    const connection = await getInstagramConnection(admin, ctx.accountId);
    if (!connection || connection.status !== 'connected') {
      return NextResponse.json(
        { error: 'Instagram não está conectado nesta conta.' },
        { status: 400 },
      );
    }

    if (conversationId) {
      const res = await syncSingleInstagramConversation(
        admin,
        connection,
        conversationId,
      );
      return NextResponse.json({ ok: true, ...res });
    }

    const cooldownKey = `${ctx.accountId}:${scope}`;
    const last = lastSyncByAccount.get(cooldownKey) ?? 0;
    const now = Date.now();
    if (!force && now - last < SYNC_COOLDOWN_MS) {
      return NextResponse.json({
        ok: true,
        throttled: true,
        conversationsSynced: 0,
        messagesInserted: 0,
        commentsSynced: 0,
        warnings: [],
      });
    }
    lastSyncByAccount.set(cooldownKey, now);

    const result = await syncInstagramAccount(admin, connection, { scope });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (
      err instanceof ComposioNotConfiguredError ||
      err instanceof ComposioExecutionError
    ) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return toErrorResponse(err);
  }
}
