import { NextResponse, type NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { verifyComposioWebhookSignature } from '@/adapto/channels/rules';
import { getComposioWebhookSecret } from '@/adapto/channels/server/composio';
import { processComposioInstagramWebhook } from '@/adapto/channels/server/instagram-sync';

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const secret = getComposioWebhookSecret();
  if (!secret) {
    return NextResponse.json(
      { error: 'Webhook do Composio não configurado (COMPOSIO_WEBHOOK_SECRET).' },
      { status: 503 },
    );
  }

  const rawBody = await request.text();
  if (rawBody.length > 512_000) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  const signature =
    request.headers.get('webhook-signature') ??
    request.headers.get('x-composio-signature') ??
    request.headers.get('x-hub-signature-256');

  if (!verifyComposioWebhookSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Malformed JSON' }, { status: 400 });
  }

  try {
    const result = await processComposioInstagramWebhook(
      supabaseAdmin(),
      payload,
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error(
      '[composio/webhook] erro ao processar evento:',
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      { error: 'Webhook processing failed' },
      { status: 500 },
    );
  }
}
