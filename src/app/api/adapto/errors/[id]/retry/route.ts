// ============================================================
// /api/adapto/errors/[id]/retry
//
//   POST — reprocessa um evento salvo em `adapto_system_errors`.
//          Apenas admin/owner.
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { retrySystemErrorRecord } from '@/adapto/system-errors/server';
import { reprocessWahaEvent } from '@/adapto/system-errors/reprocess-waha';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('admin');
    const { id } = await context.params;

    const result = await retrySystemErrorRecord({
      db: ctx.supabase,
      accountId: ctx.accountId,
      userId: ctx.userId,
      errorId: id,
      reprocess: (payload) => reprocessWahaEvent(payload, request.url, id),
    });

    if (!result.found) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    return NextResponse.json(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
