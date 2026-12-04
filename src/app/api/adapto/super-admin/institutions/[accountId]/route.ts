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

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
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
    name?: unknown;
    plan?: unknown;
    overrides?: unknown;
    notes?: unknown;
  } | null;

  if (!body) {
    return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 });
  }

  const admin = supabaseAdmin();

  const { data: existingAccount, error: accErr } = await admin
    .from('accounts')
    .select('id, name')
    .eq('id', accountId)
    .maybeSingle();

  if (accErr) {
    return NextResponse.json(
      { error: 'Falha ao consultar instituição.' },
      { status: 500 }
    );
  }
  if (!existingAccount) {
    return NextResponse.json(
      { error: 'Instituição não encontrada.' },
      { status: 404 }
    );
  }

  if (typeof body.name === 'string') {
    const trimmed = body.name.trim().slice(0, 120);
    if (!trimmed) {
      return NextResponse.json(
        { error: 'O nome da instituição não pode ficar vazio.' },
        { status: 400 }
      );
    }
    const { error: nameErr } = await admin
      .from('accounts')
      .update({ name: trimmed })
      .eq('id', accountId);
    if (nameErr) {
      return NextResponse.json(
        { error: 'Falha ao atualizar nome da instituição.' },
        { status: 500 }
      );
    }
  }

  const { data: currentEnt } = await admin
    .from('adapto_account_entitlements')
    .select('plan, module_overrides, notes')
    .eq('account_id', accountId)
    .maybeSingle();

  const currentPlan: AccountPlan = isAccountPlan(currentEnt?.plan)
    ? currentEnt.plan
    : 'basic';

  if (body.plan !== undefined && !isAccountPlan(body.plan)) {
    return NextResponse.json(
      { error: 'Plano inválido (use basic, intermediate ou complete).' },
      { status: 400 }
    );
  }

  const nextPlan: AccountPlan =
    body.plan !== undefined ? body.plan : currentPlan;

  const rawOverrides =
    body.overrides !== undefined
      ? sanitizeModuleOverrides(body.overrides)
      : sanitizeModuleOverrides(currentEnt?.module_overrides);

  const nextOverrides = compactModuleOverrides(nextPlan, rawOverrides);

  const nextNotes =
    body.notes !== undefined
      ? typeof body.notes === 'string'
        ? body.notes.trim().slice(0, 1000) || null
        : null
      : (currentEnt?.notes ?? null);

  const { error: upsertErr } = await admin
    .from('adapto_account_entitlements')
    .upsert(
      {
        account_id: accountId,
        plan: nextPlan,
        module_overrides: nextOverrides,
        notes: nextNotes,
        updated_by: guard.session.email,
      },
      { onConflict: 'account_id' }
    );

  if (upsertErr) {
    console.error('[super-admin] entitlements update failed:', upsertErr);
    return NextResponse.json(
      { error: 'Falha ao salvar liberações.' },
      { status: 500 }
    );
  }

  invalidateEntitlementsCache(accountId);

  const resolved = buildEntitlements(nextPlan, nextOverrides);
  return NextResponse.json({
    ok: true,
    plan: resolved.plan,
    overrides: resolved.overrides,
    modules: resolved.modules,
    notes: nextNotes,
    updatedBy: guard.session.email,
  });
}
