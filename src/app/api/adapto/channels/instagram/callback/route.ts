import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentAccount } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { verifyOAuthState } from '@/adapto/channels/rules';
import {
  findActiveInstagramConnectionInComposio,
  getOAuthStateSecret,
} from '@/adapto/channels/server/composio';
import {
  ensureConnectionProfile,
  getInstagramConnection,
} from '@/adapto/channels/server/instagram-sync';

function redirectWithQuery(
  request: NextRequest,
  path: string,
  params: Record<string, string>,
): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = path;
  url.search = '';
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return NextResponse.redirect(url);
}

export async function GET(request: NextRequest) {
  const stateToken = request.nextUrl.searchParams.get('state');
  const queryConnectedAccountId =
    request.nextUrl.searchParams.get('connectedAccountId') ??
    request.nextUrl.searchParams.get('connected_account_id');
  const oauthStatus = request.nextUrl.searchParams.get('status');

  let statePayload = null;
  try {
    statePayload = verifyOAuthState(stateToken, getOAuthStateSecret());
  } catch {
    statePayload = null;
  }

  const fallbackPath = statePayload?.returnTo || '/instagram';

  if (!statePayload) {
    return redirectWithQuery(request, '/instagram', {
      ig_error: 'invalid_state',
    });
  }

  // Confirma que a sessão autenticada pertence à mesma conta do state
  try {
    const ctx = await getCurrentAccount();
    if (ctx.accountId !== statePayload.accountId) {
      return redirectWithQuery(request, fallbackPath, {
        ig_error: 'account_mismatch',
      });
    }
  } catch {
    return redirectWithQuery(request, '/login', {
      next: fallbackPath,
    });
  }

  if (oauthStatus && oauthStatus.toLowerCase() === 'failed') {
    const admin = supabaseAdmin();
    await admin
      .from('adapto_channel_connections')
      .update({
        status: 'error',
        last_error: 'Autorização cancelada ou rejeitada no Instagram.',
      })
      .eq('account_id', statePayload.accountId)
      .eq('channel', 'instagram')
      .eq('provider', 'composio');

    return redirectWithQuery(request, fallbackPath, {
      ig_error: 'oauth_failed',
    });
  }

  try {
    const admin = supabaseAdmin();
    const existing = await getInstagramConnection(
      admin,
      statePayload.accountId,
    );

    const active = await findActiveInstagramConnectionInComposio(
      statePayload.accountId,
      queryConnectedAccountId ?? existing?.composio_connected_account_id,
    );

    if (!active) {
      return redirectWithQuery(request, fallbackPath, {
        ig_error: 'not_active',
      });
    }

    const { data: updated, error: updateErr } = await admin
      .from('adapto_channel_connections')
      .upsert(
        {
          account_id: statePayload.accountId,
          channel: 'instagram',
          provider: 'composio',
          status: 'connected',
          composio_connected_account_id: active.id,
          composio_auth_config_id:
            active.authConfigId ?? existing?.composio_auth_config_id ?? null,
          connected_at: new Date().toISOString(),
          last_error: null,
        },
        { onConflict: 'account_id,channel,provider' },
      )
      .select('*')
      .single();

    if (updateErr || !updated) {
      return redirectWithQuery(request, fallbackPath, {
        ig_error: 'persist_failed',
      });
    }

    await ensureConnectionProfile(admin, updated);

    return redirectWithQuery(request, fallbackPath, {
      ig_connected: '1',
    });
  } catch (err) {
    console.error(
      '[instagram/callback] erro ao finalizar conexão:',
      err instanceof Error ? err.message : err,
    );
    return redirectWithQuery(request, fallbackPath, {
      ig_error: 'callback_error',
    });
  }
}
