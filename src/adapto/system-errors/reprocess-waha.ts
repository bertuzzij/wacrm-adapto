// ============================================================
// Ponte de reprocessamento: reenvia um `raw_payload` salvo em
// `adapto_system_errors` pelo mesmo handler `/api/whatsapp/waha-webhook`.
// ============================================================

import { POST as wahaWebhookPost } from '@/app/api/whatsapp/waha-webhook/route';
import type { ReprocessOutcome } from './server';

export async function reprocessWahaEvent(
  rawPayload: Record<string, unknown>,
  requestUrl: string,
  errorId: string,
): Promise<ReprocessOutcome> {
  const token = process.env.WAHA_WEBHOOK_SECRET?.trim();
  if (!token) {
    return {
      ok: false,
      errorCode: 'missing_webhook_secret',
      errorMessage: 'WAHA_WEBHOOK_SECRET não está configurado no servidor.',
    };
  }

  try {
    const req = new Request(new URL('/api/whatsapp/waha-webhook', requestUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-token': token,
        'x-adapto-reprocess-error-id': errorId,
        'x-adapto-sync-reprocess': '1',
      },
      body: JSON.stringify(rawPayload),
    });

    const res = await wahaWebhookPost(req);
    const body = (await res.json().catch(() => ({}))) as {
      status?: string;
      error?: string;
      errorCode?: string;
      errorMessage?: string;
      diagnostics?: Record<string, unknown> | null;
    };

    if (!res.ok) {
      return {
        ok: false,
        errorCode: body.errorCode ?? `http_${res.status}`,
        errorMessage:
          body.errorMessage ?? body.error ?? `Webhook retornou HTTP ${res.status}.`,
        diagnostics: body.diagnostics ?? null,
      };
    }

    if (body.status === 'error_logged' || body.status === 'reprocess_failed') {
      return {
        ok: false,
        errorCode: body.errorCode ?? 'lid_resolution_failed',
        errorMessage:
          body.errorMessage ?? 'Não foi possível resolver o remetente ao reprocessar.',
        diagnostics: body.diagnostics ?? null,
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'reprocess_exception',
      errorMessage:
        err instanceof Error ? err.message : 'Erro inesperado ao reprocessar evento.',
    };
  }
}
