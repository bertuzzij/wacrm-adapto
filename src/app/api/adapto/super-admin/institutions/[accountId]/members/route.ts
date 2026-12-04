import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { requireSuperAdmin } from '@/adapto/super-admin/auth';
import { isValidEmail, validatePassword } from '@/adapto/admin-password/rules';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_ROLES = new Set(['admin', 'agent', 'viewer']);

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
    fullName?: unknown;
    email?: unknown;
    password?: unknown;
    role?: unknown;
  } | null;

  const fullName =
    typeof body?.fullName === 'string' ? body.fullName.trim().slice(0, 120) : '';
  const email =
    typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const role = typeof body?.role === 'string' ? body.role.trim() : 'admin';

  if (!fullName) {
    return NextResponse.json(
      { error: 'Informe o nome completo.' },
      { status: 400 }
    );
  }
  if (!isValidEmail(email)) {
    return NextResponse.json({ error: 'E-mail inválido.' }, { status: 400 });
  }
  if (!validatePassword(password).ok) {
    return NextResponse.json(
      { error: 'A senha precisa ter pelo menos 6 caracteres.' },
      { status: 400 }
    );
  }
  if (!ALLOWED_ROLES.has(role)) {
    return NextResponse.json(
      { error: 'Papel inválido (use admin, agent ou viewer).' },
      { status: 400 }
    );
  }

  const admin = supabaseAdmin();

  const { data: account } = await admin
    .from('accounts')
    .select('id')
    .eq('id', accountId)
    .maybeSingle();

  if (!account) {
    return NextResponse.json(
      { error: 'Instituição não encontrada.' },
      { status: 404 }
    );
  }

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });

  if (createErr || !created.user) {
    const msg = createErr?.message ?? 'Falha ao criar usuário.';
    const isDuplicate =
      msg.toLowerCase().includes('already') ||
      msg.toLowerCase().includes('registered') ||
      msg.toLowerCase().includes('exists');
    return NextResponse.json(
      {
        error: isDuplicate
          ? 'Já existe um usuário cadastrado com este e-mail.'
          : msg,
      },
      { status: isDuplicate ? 409 : 500 }
    );
  }

  const newUserId = created.user.id;

  try {
    const { data: profile } = await admin
      .from('profiles')
      .select('account_id')
      .eq('user_id', newUserId)
      .maybeSingle();

    const orphanAccountId = (profile?.account_id as string | null) ?? null;

    const { error: moveErr } = await admin.from('profiles').upsert(
      {
        user_id: newUserId,
        email,
        full_name: fullName,
        account_id: accountId,
        account_role: role,
      },
      { onConflict: 'user_id' }
    );

    if (moveErr) {
      throw new Error(`profile move failed: ${moveErr.message}`);
    }

    if (orphanAccountId && orphanAccountId !== accountId) {
      await admin
        .from('accounts')
        .delete()
        .eq('id', orphanAccountId)
        .eq('owner_user_id', newUserId);
    }

    return NextResponse.json({ ok: true, userId: newUserId }, { status: 201 });
  } catch (err) {
    console.error('[super-admin] add member failed, rolling back:', err);
    await admin.auth.admin.deleteUser(newUserId).catch(() => {});
    return NextResponse.json(
      { error: 'Falha ao vincular usuário à instituição.' },
      { status: 500 }
    );
  }
}
