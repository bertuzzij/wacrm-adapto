import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  findActiveInstagramConnectionInComposio,
  getComposioWebhookSecret,
  getConfiguredInstagramAuthConfigId,
  isComposioConfigured,
} from '@/adapto/channels/server/composio';
import {
  ensureConnectionProfile,
  getInstagramConnection,
} from '@/adapto/channels/server/instagram-sync';

export async function GET() {
  try {
    const ctx = await getCurrentAccount();
    const composioConfigured = isComposioConfigured();
    const authConfigConfigured = getConfiguredInstagramAuthConfigId() !== null;
    const webhookConfigured = getComposioWebhookSecret() !== null;

    let connection = await getInstagramConnection(ctx.supabase, ctx.accountId);

    // Se a conexão ainda estava pendente (ex.: usuário fechou o popup antes do callback),
    // reconcilia automaticamente com o Composio.
    if (composioConfigured && connection && connection.status === 'pending') {
      try {
        const active = await findActiveInstagramConnectionInComposio(
          ctx.accountId,
          connection.composio_connected_account_id,
        );
        if (active) {
          const admin = supabaseAdmin();
          const { data: updated } = await admin
            .from('adapto_channel_connections')
            .update({
              status: 'connected',
              composio_connected_account_id: active.id,
              composio_auth_config_id:
                active.authConfigId ?? connection.composio_auth_config_id,
              connected_at: new Date().toISOString(),
              last_error: null,
            })
            .eq('id', connection.id)
            .select('*')
            .single();

          if (updated) {
            connection = await ensureConnectionProfile(admin, updated);
          }
        }
      } catch (err) {
        console.warn(
          '[instagram/status] reconciliação pendente falhou:',
          err instanceof Error ? err.message : err,
        );
      }
    }

    return NextResponse.json({
      composioConfigured,
      authConfigConfigured,
      webhookConfigured,
      connection,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
