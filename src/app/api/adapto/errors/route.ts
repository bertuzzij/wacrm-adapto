// ============================================================
// /api/adapto/errors
//
//   GET  — lista erros de integração/webhook, resumo de contagens
//          e (opcionalmente) falhas de envio recentes.
//   POST — ações em lote (apenas admin/owner): `retry_all_open`.
// ============================================================

import { NextResponse } from 'next/server';
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  listOutboundFailedMessages,
  listSystemErrors,
  loadSystemErrorsSummary,
  retrySystemErrorRecord,
  type SystemErrorStatus,
} from '@/adapto/system-errors/server';
import { reprocessWahaEvent } from '@/adapto/system-errors/reprocess-waha';

const VALID_STATUSES = new Set(['open', 'resolved', 'dismissed', 'all']);

export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const url = new URL(request.url);
    const rawStatus = url.searchParams.get('status') ?? 'open';
    const status = (VALID_STATUSES.has(rawStatus) ? rawStatus : 'open') as
      | SystemErrorStatus
      | 'all';
    const category = url.searchParams.get('category') ?? 'all';
    const search = url.searchParams.get('search') ?? '';
    const summaryOnly = url.searchParams.get('summary') === '1';

    if (summaryOnly) {
      const summary = await loadSystemErrorsSummary(ctx.supabase, ctx.accountId);
      return NextResponse.json({ summary });
    }

    const [summary, errors, outboundFailed] = await Promise.all([
      loadSystemErrorsSummary(ctx.supabase, ctx.accountId),
      listSystemErrors(ctx.supabase, ctx.accountId, {
        status,
        category,
        search,
        limit: 50,
      }),
      listOutboundFailedMessages(ctx.supabase, ctx.accountId, 50),
    ]);

    return NextResponse.json({
      summary,
      errors,
      outboundFailed,
      canManage: ctx.role === 'owner' || ctx.role === 'admin',
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as { action?: string };

    if (body.action !== 'retry_all_open') {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    const openErrors = await listSystemErrors(ctx.supabase, ctx.accountId, {
      status: 'open',
      limit: 50,
    });

    let attempted = 0;
    let resolved = 0;
    let failed = 0;

    for (const item of openErrors) {
      if (!item.raw_payload) continue;
      attempted += 1;
      const result = await retrySystemErrorRecord({
        db: ctx.supabase,
        accountId: ctx.accountId,
        userId: ctx.userId,
        errorId: item.id,
        reprocess: (payload) => reprocessWahaEvent(payload, request.url, item.id),
      });
      if (result.resolved) {
        resolved += 1;
      } else {
        failed += 1;
      }
    }

    return NextResponse.json({ attempted, resolved, failed });
  } catch (err) {
    return toErrorResponse(err);
  }
}
