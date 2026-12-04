import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { requireSuperAdmin } from '@/adapto/super-admin/auth';
import { validatePassword } from '@/adapto/admin-password/rules';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  context: { params: Promise<{ accountId: string }> }
) {
  const guard = await requireSuperAdmin();
  if (!guard.ok) return guard.response;

  const { accountId } = await context.params;
  if (!UUID_RE.test(accountId)) {
    return NextResponse.json({ error: 'Conta inválida.' }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as {
    userId?: unknown;
    password?: unknown;
  } | null;

  const userId = typeof body?.userId === 'string' ? body.userId.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';

  if (!UUID_RE.test(userId)) {
    return NextResponse.json({ error: 'Usuário inválido.' }, { status: 400 });
  }
  if (!validatePassword(password).ok) {
    return NextResponse.json(
      { error: 'A senha precisa ter pelo menos 6 caracteres.' },
      { status: 400 }
    );
  }

  const admin = supabaseAdmin();

  const { data: member } = await admin
    .from('profiles')
    .select('user_id')
    .eq('user_id', userId)
    .eq('account_id', accountId)
    .maybeSingle();

  if (!member) {
    return NextResponse.json(
      { error: 'Usuário não pertence a esta instituição.' },
      { status: 404 }
    );
  }

  const { error: updErr } = await admin.auth.admin.updateUserById(userId, {
    password,
  });

  if (updErr) {
    console.error('[super-admin] password reset failed:', updErr);
    return NextResponse.json(
      { error: 'Falha ao redefinir a senha.' },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true });
}
