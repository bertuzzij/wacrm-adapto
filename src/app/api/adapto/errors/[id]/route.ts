// ============================================================
// /api/adapto/errors/[id]
//
//   PATCH — atualiza o status de um erro (`resolved` | `dismissed` | `open`).
//           Apenas admin/owner.
// ============================================================

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';

const ALLOWED_STATUSES = new Set(['open', 'resolved', 'dismissed']);

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('admin');
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { status?: string };

    if (!body.status || !ALLOWED_STATUSES.has(body.status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
    }

    const patch: Record<string, unknown> = { status: body.status };
    if (body.status === 'resolved' || body.status === 'dismissed') {
      patch.resolved_at = new Date().toISOString();
      patch.resolved_by = ctx.userId;
    } else {
      patch.resolved_at = null;
      patch.resolved_by = null;
    }

    const { data, error } = await ctx.supabase
      .from('adapto_system_errors')
      .update(patch)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id, status')
      .maybeSingle();

    if (error) {
      console.error('[adapto/errors/patch]', error.message);
      return NextResponse.json({ error: 'Failed to update error' }, { status: 500 });
    }
    if (!data) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    return NextResponse.json({ item: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
