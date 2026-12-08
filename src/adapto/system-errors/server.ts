// ============================================================
// Backend da Central de Erros (`adapto_system_errors`).
//
// Registra falhas de processamento de webhook/integração (ex.: conversão
// de LID, WAHA fora do ar) com payload sanitizado, lista com filtros e
// permite reprocessar eventos perdidos quando a conexão/WAHA normalizar.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { canRetry } from '@/adapto/inbox/retry';

export type SystemErrorStatus = 'open' | 'resolved' | 'dismissed';
export type SystemErrorSeverity = 'error' | 'warning';
export type SystemErrorCategory =
  | 'lid_resolution'
  | 'waha_unreachable'
  | 'webhook_processing';

export interface SystemErrorRow {
  id: string;
  account_id: string;
  source: string;
  category: SystemErrorCategory | string;
  severity: SystemErrorSeverity;
  status: SystemErrorStatus;
  event_type: string | null;
  sender_ref: string | null;
  sender_name: string | null;
  message_preview: string | null;
  error_code: string;
  error_message: string;
  diagnostics: Record<string, unknown> | null;
  raw_payload: Record<string, unknown> | null;
  retry_count: number;
  last_retry_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  created_at: string;
}

export interface RecordSystemErrorInput {
  accountId: string;
  source?: string;
  category: SystemErrorCategory;
  severity?: SystemErrorSeverity;
  eventType?: string | null;
  senderRef?: string | null;
  senderName?: string | null;
  messagePreview?: string | null;
  errorCode: string;
  errorMessage: string;
  diagnostics?: Record<string, unknown> | null;
  rawPayload?: unknown;
}

const MAX_PAYLOAD_BYTES = 32_000;
const MAX_PREVIEW_CHARS = 240;

const SENSITIVE_KEYS = new Set([
  'token',
  'secret',
  'authorization',
  'x-api-key',
  'apikey',
  'api_key',
  'password',
]);

/** Remove chaves sensíveis e limita o tamanho do payload antes de persistir. */
export function sanitizeRawPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;

  const redact = (value: unknown, depth = 0): unknown => {
    if (depth > 8) return '[truncated]';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      return value.length > 2_000 ? `${value.slice(0, 2_000)}…[truncated]` : value;
    }
    if (Array.isArray(value)) {
      return value.slice(0, 50).map((item) => redact(item, depth + 1));
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_KEYS.has(k.toLowerCase())) {
          out[k] = '[redacted]';
        } else {
          out[k] = redact(v, depth + 1);
        }
      }
      return out;
    }
    return value;
  };

  try {
    const cleaned = redact(payload) as Record<string, unknown>;
    const serialized = JSON.stringify(cleaned);
    if (serialized.length <= MAX_PAYLOAD_BYTES) {
      return cleaned;
    }
    // Se ainda exceder 32KB, preserva o esqueleto útil para diagnóstico/retry.
    const obj = cleaned as {
      event?: unknown;
      session?: unknown;
      me?: unknown;
      payload?: Record<string, unknown>;
    };
    return {
      event: obj.event,
      session: obj.session,
      me: obj.me,
      payload: obj.payload
        ? {
            id: obj.payload.id,
            from: obj.payload.from,
            to: obj.payload.to,
            fromMe: obj.payload.fromMe,
            timestamp: obj.payload.timestamp,
            body:
              typeof obj.payload.body === 'string'
                ? obj.payload.body.slice(0, 1_000)
                : undefined,
            hasMedia: obj.payload.hasMedia,
            media: obj.payload.media,
          }
        : undefined,
      _truncated: true,
    };
  } catch {
    return null;
  }
}

/** Gera uma prévia curta e segura de um payload de evento WAHA. */
export function buildMessagePreview(payload: {
  body?: string | null;
  hasMedia?: boolean;
  media?: { mimetype?: string | null; filename?: string | null } | null;
  location?: { name?: string | null } | null;
  reaction?: { text?: string | null } | null;
  vote?: { selectedOptions?: string[] } | null;
} | null | undefined): string | null {
  if (!payload) return null;
  const text = payload.body?.trim();
  if (text) {
    return text.length > MAX_PREVIEW_CHARS
      ? `${text.slice(0, MAX_PREVIEW_CHARS - 1)}…`
      : text;
  }
  if (payload.reaction?.text) {
    return `Reação: ${payload.reaction.text}`;
  }
  if (payload.vote?.selectedOptions?.length) {
    return `Voto em enquete: ${payload.vote.selectedOptions.join(', ').slice(0, 160)}`;
  }
  if (payload.location) {
    return payload.location.name ? `Localização: ${payload.location.name}` : '[Localização]';
  }
  if (payload.hasMedia) {
    const mime = (payload.media?.mimetype ?? '').toLowerCase();
    if (mime.startsWith('image/')) return '[Imagem]';
    if (mime.startsWith('video/')) return '[Vídeo]';
    if (mime.startsWith('audio/')) return '[Áudio]';
    if (payload.media?.filename) return `[Arquivo: ${payload.media.filename}]`;
    return '[Mídia]';
  }
  return null;
}

const IGNORED_ERROR_EVENT_TYPES = new Set(['message.reaction', 'reaction']);

/**
 * Eventos que não devem gerar alertas na Central de Erros.
 * Reações (inclusive em grupos ou de LIDs ainda sem mapeamento) são
 * best-effort e não justificam poluir o painel de erros de LID.
 */
export function isIgnoredSystemErrorEvent(eventType?: string | null): boolean {
  if (!eventType) return false;
  return IGNORED_ERROR_EVENT_TYPES.has(eventType.trim().toLowerCase());
}

/**
 * Grava um erro na tabela `adapto_system_errors`.
 * Best-effort: nunca lança exceção para não quebrar o fluxo chamador.
 */
export async function recordSystemError(
  db: SupabaseClient,
  input: RecordSystemErrorInput,
): Promise<string | null> {
  if (isIgnoredSystemErrorEvent(input.eventType)) {
    return null;
  }
  try {
    const { data, error } = await db
      .from('adapto_system_errors')
      .insert({
        account_id: input.accountId,
        source: input.source ?? 'waha_webhook',
        category: input.category,
        severity: input.severity ?? 'error',
        status: 'open',
        event_type: input.eventType ?? null,
        sender_ref: input.senderRef ?? null,
        sender_name: input.senderName?.trim() || null,
        message_preview: input.messagePreview?.slice(0, MAX_PREVIEW_CHARS) ?? null,
        error_code: input.errorCode,
        error_message: input.errorMessage,
        diagnostics: input.diagnostics ?? null,
        raw_payload: sanitizeRawPayload(input.rawPayload),
      })
      .select('id')
      .single();

    if (error) {
      console.error('[system-errors] failed to record error:', error.message);
      return null;
    }
    return (data as { id: string } | null)?.id ?? null;
  } catch (err) {
    console.error('[system-errors] unexpected error while recording:', err);
    return null;
  }
}

export interface ListSystemErrorsParams {
  status?: SystemErrorStatus | 'all';
  category?: string | 'all';
  search?: string;
  limit?: number;
}

export interface SystemErrorsSummary {
  openCount: number;
  lidErrors24h: number;
  failedOutbound24h: number;
}

export interface OutboundFailedMessageItem {
  id: string;
  conversationId: string;
  contactName: string | null;
  contactPhone: string | null;
  contentType: string;
  canRetry: boolean;
  preview: string | null;
  errorCode: string | null;
  errorTitle: string | null;
  at: string;
}

export async function loadSystemErrorsSummary(
  db: SupabaseClient,
  accountId: string,
): Promise<SystemErrorsSummary> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [openRes, lidRes, outboundRes] = await Promise.all([
    db
      .from('adapto_system_errors')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'open'),
    db
      .from('adapto_system_errors')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('category', 'lid_resolution')
      .gte('created_at', since),
    db
      .from('messages')
      .select('id, conversations!inner(account_id)', { count: 'exact', head: true })
      .eq('conversations.account_id', accountId)
      .eq('status', 'failed')
      .gte('created_at', since),
  ]);

  return {
    openCount: openRes.count ?? 0,
    lidErrors24h: lidRes.count ?? 0,
    failedOutbound24h: outboundRes.count ?? 0,
  };
}

export async function listSystemErrors(
  db: SupabaseClient,
  accountId: string,
  params: ListSystemErrorsParams = {},
): Promise<SystemErrorRow[]> {
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  let query = db
    .from('adapto_system_errors')
    .select('*')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (params.status && params.status !== 'all') {
    query = query.eq('status', params.status);
  }
  if (params.category && params.category !== 'all') {
    query = query.eq('category', params.category);
  }
  const q = params.search?.trim();
  if (q) {
    const safe = q.replace(/[%_,]/g, '');
    if (safe) {
      query = query.or(
        `sender_ref.ilike.%${safe}%,sender_name.ilike.%${safe}%,error_message.ilike.%${safe}%,error_code.ilike.%${safe}%`,
      );
    }
  }

  const { data, error } = await query;
  if (error) {
    console.error('[system-errors] list query failed:', error.message);
    return [];
  }
  return (data ?? []) as SystemErrorRow[];
}

export async function listOutboundFailedMessages(
  db: SupabaseClient,
  accountId: string,
  limit = 50,
): Promise<OutboundFailedMessageItem[]> {
  const { data, error } = await db
    .from('messages')
    .select(
      'id, conversation_id, content_text, content_type, media_url, template_name, failure_code, failure_title, created_at, conversations!inner(account_id, contacts(name, phone))',
    )
    .eq('conversations.account_id', accountId)
    .eq('status', 'failed')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error || !data) return [];

  return data.map((row) => {
    const conv = Array.isArray(row.conversations)
      ? row.conversations[0]
      : row.conversations;
    const contact = conv
      ? Array.isArray(conv.contacts)
        ? conv.contacts[0]
        : conv.contacts
      : null;

    const contentType = String(row.content_type ?? 'text');
    const retryable =
      canRetry({
        status: 'failed',
        content_type: contentType as never,
        content_text: (row.content_text as string | null) ?? undefined,
        media_url: (row.media_url as string | null) ?? undefined,
      }) ||
      (contentType === 'template' &&
        typeof row.template_name === 'string' &&
        row.template_name.trim().length > 0);

    return {
      id: row.id as string,
      conversationId: row.conversation_id as string,
      contactName: (contact?.name as string | null) ?? null,
      contactPhone: (contact?.phone as string | null) ?? null,
      contentType,
      canRetry: retryable,
      preview:
        (row.content_text as string | null)?.slice(0, 140) ||
        (row.content_type ? `[${row.content_type}]` : null),
      errorCode: (row.failure_code as string | null) ?? null,
      errorTitle: (row.failure_title as string | null) ?? null,
      at: row.created_at as string,
    };
  });
}

export interface ReprocessOutcome {
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  diagnostics?: Record<string, unknown> | null;
}

/**
 * Reprocessa um erro salvo executando o callback de reenvio ao webhook.
 * Atualiza o registro para `resolved` se sucesso, ou incrementa `retry_count`.
 */
export async function retrySystemErrorRecord(args: {
  db: SupabaseClient;
  accountId: string;
  userId: string;
  errorId: string;
  reprocess: (rawPayload: Record<string, unknown>) => Promise<ReprocessOutcome>;
}): Promise<{
  found: boolean;
  resolved: boolean;
  errorCode?: string;
  errorMessage?: string;
}> {
  const { data, error } = await args.db
    .from('adapto_system_errors')
    .select('*')
    .eq('id', args.errorId)
    .eq('account_id', args.accountId)
    .maybeSingle();

  if (error || !data) {
    return { found: false, resolved: false };
  }

  const row = data as SystemErrorRow;
  if (!row.raw_payload) {
    return {
      found: true,
      resolved: false,
      errorCode: 'no_payload',
      errorMessage: 'Este registro não possui payload salvo para reprocessamento.',
    };
  }

  const now = new Date().toISOString();
  const nextRetryCount = (row.retry_count ?? 0) + 1;

  const outcome = await args.reprocess(row.raw_payload);

  if (outcome.ok) {
    await args.db
      .from('adapto_system_errors')
      .update({
        status: 'resolved',
        retry_count: nextRetryCount,
        last_retry_at: now,
        resolved_at: now,
        resolved_by: args.userId,
      })
      .eq('id', row.id)
      .eq('account_id', args.accountId);

    return { found: true, resolved: true };
  }

  await args.db
    .from('adapto_system_errors')
    .update({
      retry_count: nextRetryCount,
      last_retry_at: now,
      ...(outcome.errorCode ? { error_code: outcome.errorCode } : {}),
      ...(outcome.errorMessage ? { error_message: outcome.errorMessage } : {}),
      ...(outcome.diagnostics ? { diagnostics: outcome.diagnostics } : {}),
    })
    .eq('id', row.id)
    .eq('account_id', args.accountId);

  return {
    found: true,
    resolved: false,
    errorCode: outcome.errorCode,
    errorMessage: outcome.errorMessage,
  };
}
