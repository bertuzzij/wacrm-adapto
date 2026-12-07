import { NextResponse, type NextRequest } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { signOAuthState } from '@/adapto/channels/rules';
import {
  ComposioExecutionError,
  ComposioNotConfiguredError,
  createInstagramConnectLink,
  disconnectComposioAccount,
  getOAuthStateSecret,
} from '@/adapto/channels/server/composio';
import { getInstagramConnection } from '@/adapto/channels/server/instagram-sync';

function resolveAppOrigin(request: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const proto = request.headers.get('x-forwarded-proto') || 'http';
  const host =
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    request.nextUrl.host;
  return `${proto}://${host}`;
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRole('admin');

    let returnTo = '/instagram';
    try {
      const body = (await request.json()) as { returnTo?: unknown };
      if (
        typeof body?.returnTo === 'string' &&
        body.returnTo.startsWith('/') &&
        !body.returnTo.startsWith('//')
      ) {
        returnTo = body.returnTo;
      }
    } catch {
      // body opcional
    }

    const state = signOAuthState(
      {
        accountId: ctx.accountId,
        userId: ctx.userId,
        channel: 'instagram',
        returnTo,
        issuedAt: Date.now(),
      },
      getOAuthStateSecret(),
    );

    const origin = resolveAppOrigin(request);
    const callbackUrl = `${origin}/api/adapto/channels/instagram/callback?state=${encodeURIComponent(
      state,
    )}`;

    const link = await createInstagramConnectLink({
      accountId: ctx.accountId,
      callbackUrl,
    });

    const admin = supabaseAdmin();
    const { error: upsertErr } = await admin
      .from('adapto_channel_connections')
      .upsert(
        {
          account_id: ctx.accountId,
          channel: 'instagram',
          provider: 'composio',
          status: 'pending',
          composio_entity_id: link.composioUserId,
          composio_connected_account_id: link.connectedAccountId,
          composio_auth_config_id: link.authConfigId,
          last_error: null,
          created_by: ctx.userId,
        },
        { onConflict: 'account_id,channel,provider' },
      );

    if (upsertErr) {
      console.error(
        '[instagram/connect] erro ao salvar conexão pendente:',
        upsertErr.message,
      );
      return NextResponse.json(
        { error: 'Não foi possível iniciar a conexão do Instagram.' },
        { status: 500 },
      );
    }

    return NextResponse.json({
      redirectUrl: link.redirectUrl,
      connectedAccountId: link.connectedAccountId,
    });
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

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requireRole('admin');

    let clearHistory = false;
    try {
      const body = (await request.json()) as { clearHistory?: unknown };
      clearHistory = body?.clearHistory === true;
    } catch {
      // body opcional
    }

    const admin = supabaseAdmin();
    const existing = await getInstagramConnection(admin, ctx.accountId);

    if (existing?.composio_connected_account_id) {
      try {
        await disconnectComposioAccount(existing.composio_connected_account_id);
      } catch (err) {
        // Best-effort: desconexão local não deve ficar travada se o Composio já revogou
        console.warn(
          '[instagram/connect] falha ao revogar no Composio:',
          err instanceof Error ? err.message : err,
        );
      }
    }

    if (existing) {
      await admin
        .from('adapto_channel_connections')
        .update({
          status: 'disconnected',
          composio_connected_account_id: null,
          external_account_id: null,
          username: null,
          display_name: null,
          avatar_url: null,
          connected_at: null,
          last_synced_at: null,
          last_error: null,
        })
        .eq('id', existing.id);
    }

    if (clearHistory) {
      await Promise.all([
        admin
          .from('adapto_instagram_messages')
          .delete()
          .eq('account_id', ctx.accountId),
        admin
          .from('adapto_instagram_comments')
          .delete()
          .eq('account_id', ctx.accountId),
      ]);
      await admin
        .from('adapto_instagram_conversations')
        .delete()
        .eq('account_id', ctx.accountId);
    }

    return NextResponse.json({ ok: true, clearedHistory: clearHistory });
  } catch (err) {
    return toErrorResponse(err);
  }
}
