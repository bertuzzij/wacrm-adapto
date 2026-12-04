import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { requireSuperAdmin } from '@/adapto/super-admin/auth';
import {
  buildEntitlements,
  compactModuleOverrides,
  isAccountPlan,
  sanitizeModuleOverrides,
  type AccountPlan,
} from '@/adapto/entitlements/modules';
import { invalidateEntitlementsCache } from '@/adapto/entitlements/server';
import { isValidEmail, validatePassword } from '@/adapto/admin-password/rules';

interface AccountRow {
  id: string;
  name: string;
  owner_user_id: string;
  created_at: string;
  updated_at: string;
}

interface EntitlementRow {
  account_id: string;
  plan: string;
  module_overrides: unknown;
  notes: string | null;
  updated_by: string | null;
  updated_at: string;
}

interface ProfileRow {
  user_id: string;
  account_id: string | null;
  account_role: string | null;
  full_name: string | null;
  email: string;
  created_at: string;
}

export async function GET() {
  const guard = await requireSuperAdmin();
  if (!guard.ok) return guard.response;

  const admin = supabaseAdmin();

  const [accountsRes, entitlementsRes, profilesRes] = await Promise.all([
    admin
      .from('accounts')
      .select('id, name, owner_user_id, created_at, updated_at')
      .order('created_at', { ascending: true }),
    admin
      .from('adapto_account_entitlements')
      .select('account_id, plan, module_overrides, notes, updated_by, updated_at'),
    admin
      .from('profiles')
      .select('user_id, account_id, account_role, full_name, email, created_at')
      .order('created_at', { ascending: true }),
  ]);

  if (accountsRes.error) {
    console.error('[super-admin] accounts fetch failed:', accountsRes.error);
    return NextResponse.json(
      { error: 'Falha ao carregar instituições.' },
      { status: 500 }
    );
  }

  const entitlementsByAccount = new Map<string, EntitlementRow>();
  for (const row of (entitlementsRes.data ?? []) as EntitlementRow[]) {
    entitlementsByAccount.set(row.account_id, row);
  }

  const membersByAccount = new Map<string, ProfileRow[]>();
  for (const p of (profilesRes.data ?? []) as ProfileRow[]) {
    if (!p.account_id) continue;
    const list = membersByAccount.get(p.account_id) ?? [];
    list.push(p);
    membersByAccount.set(p.account_id, list);
  }

  const institutions = ((accountsRes.data ?? []) as AccountRow[]).map((acc) => {
    const entRow = entitlementsByAccount.get(acc.id);
    const plan: AccountPlan = isAccountPlan(entRow?.plan) ? entRow.plan : 'basic';
    const entitlements = buildEntitlements(plan, entRow?.module_overrides);
    const members = (membersByAccount.get(acc.id) ?? []).map((m) => ({
      userId: m.user_id,
      fullName: m.full_name ?? '',
      email: m.email,
      role: m.account_role ?? 'viewer',
      createdAt: m.created_at,
    }));

    return {
      id: acc.id,
      name: acc.name,
      ownerUserId: acc.owner_user_id,
      createdAt: acc.created_at,
      updatedAt: acc.updated_at,
      plan: entitlements.plan,
      overrides: entitlements.overrides,
      modules: entitlements.modules,
      notes: entRow?.notes ?? null,
      entitlementsUpdatedBy: entRow?.updated_by ?? null,
      entitlementsUpdatedAt: entRow?.updated_at ?? null,
      members,
    };
  });

  return NextResponse.json(
    { institutions },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: Request) {
  const guard = await requireSuperAdmin();
  if (!guard.ok) return guard.response;

  const body = (await request.json().catch(() => null)) as {
    institutionName?: unknown;
    ownerName?: unknown;
    ownerEmail?: unknown;
    ownerPassword?: unknown;
    plan?: unknown;
    overrides?: unknown;
    notes?: unknown;
  } | null;

  const institutionName =
    typeof body?.institutionName === 'string'
      ? body.institutionName.trim().slice(0, 120)
      : '';
  const ownerName =
    typeof body?.ownerName === 'string'
      ? body.ownerName.trim().slice(0, 120)
      : '';
  const ownerEmail =
    typeof body?.ownerEmail === 'string'
      ? body.ownerEmail.trim().toLowerCase()
      : '';
  const ownerPassword =
    typeof body?.ownerPassword === 'string' ? body.ownerPassword : '';
  const plan: AccountPlan = isAccountPlan(body?.plan) ? body.plan : 'basic';
  const rawOverrides = sanitizeModuleOverrides(body?.overrides);
  const overrides = compactModuleOverrides(plan, rawOverrides);
  const notes =
    typeof body?.notes === 'string' ? body.notes.trim().slice(0, 1000) || null : null;

  if (!institutionName) {
    return NextResponse.json(
      { error: 'Informe o nome da instituição.' },
      { status: 400 }
    );
  }
  if (!ownerName) {
    return NextResponse.json(
      { error: 'Informe o nome do administrador da instituição.' },
      { status: 400 }
    );
  }
  if (!isValidEmail(ownerEmail)) {
    return NextResponse.json(
      { error: 'Informe um e-mail válido.' },
      { status: 400 }
    );
  }
  const pwCheck = validatePassword(ownerPassword);
  if (!pwCheck.ok) {
    return NextResponse.json(
      { error: 'A senha precisa ter pelo menos 6 caracteres.' },
      { status: 400 }
    );
  }

  const admin = supabaseAdmin();

  // 1. Cria o usuário via GoTrue Admin API (email confirmado, sem disparar e-mail).
  //    O trigger `on_auth_user_created` (017) cria automaticamente a conta
  //    pessoal + profile com account_role = 'owner'.
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: ownerEmail,
    password: ownerPassword,
    email_confirm: true,
    user_metadata: {
      full_name: ownerName,
    },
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

  const ownerUserId = created.user.id;

  try {
    // 2. Recupera o account_id criado pelo trigger (com pequeno fallback caso ainda não exista).
    const { data: profile, error: profileErr } = await admin
      .from('profiles')
      .select('account_id')
      .eq('user_id', ownerUserId)
      .maybeSingle();

    if (profileErr) {
      throw new Error(`profile lookup failed: ${profileErr.message}`);
    }

    let accountId = (profile?.account_id as string | null) ?? null;

    if (!accountId) {
      // Fallback defensivo caso o trigger tenha falhado silenciosamente.
      const { data: newAcc, error: accInsertErr } = await admin
        .from('accounts')
        .insert({ name: institutionName, owner_user_id: ownerUserId })
        .select('id')
        .single();
      if (accInsertErr || !newAcc) {
        throw new Error(`account bootstrap failed: ${accInsertErr?.message}`);
      }
      accountId = newAcc.id as string;

      const { error: upsertProfileErr } = await admin.from('profiles').upsert(
        {
          user_id: ownerUserId,
          full_name: ownerName,
          email: ownerEmail,
          account_id: accountId,
          account_role: 'owner',
        },
        { onConflict: 'user_id' }
      );
      if (upsertProfileErr) {
        throw new Error(`profile upsert failed: ${upsertProfileErr.message}`);
      }
    } else {
      // 3. Atualiza o nome da instituição e garante o nome do owner no perfil.
      const [accUpd, profUpd] = await Promise.all([
        admin
          .from('accounts')
          .update({ name: institutionName })
          .eq('id', accountId),
        admin
          .from('profiles')
          .update({ full_name: ownerName, account_role: 'owner' })
          .eq('user_id', ownerUserId),
      ]);
      if (accUpd.error) {
        throw new Error(`account update failed: ${accUpd.error.message}`);
      }
      if (profUpd.error) {
        throw new Error(`profile update failed: ${profUpd.error.message}`);
      }
    }

    // 4. Grava o plano e overrides na tabela de entitlements.
    const { error: entErr } = await admin
      .from('adapto_account_entitlements')
      .upsert(
        {
          account_id: accountId,
          plan,
          module_overrides: overrides,
          notes,
          updated_by: guard.session.email,
        },
        { onConflict: 'account_id' }
      );

    if (entErr) {
      throw new Error(`entitlements upsert failed: ${entErr.message}`);
    }

    invalidateEntitlementsCache(accountId);

    return NextResponse.json(
      {
        ok: true,
        accountId,
        ownerUserId,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[super-admin] create institution failed, rolling back:', err);
    await admin.auth.admin.deleteUser(ownerUserId).catch(() => {});
    return NextResponse.json(
      { error: 'Falha ao provisionar a instituição e o administrador.' },
      { status: 500 }
    );
  }
}
