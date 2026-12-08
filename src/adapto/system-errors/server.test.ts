import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildMessagePreview,
  isIgnoredSystemErrorEvent,
  recordSystemError,
  retrySystemErrorRecord,
  sanitizeRawPayload,
} from './server';

describe('sanitizeRawPayload', () => {
  it('remove chaves sensíveis (token, secret, authorization)', () => {
    const cleaned = sanitizeRawPayload({
      event: 'message',
      token: 'super-secret',
      nested: { authorization: 'Bearer abc', ok: true },
    });
    expect(cleaned).toEqual({
      event: 'message',
      token: '[redacted]',
      nested: { authorization: '[redacted]', ok: true },
    });
  });

  it('trunca payloads muito grandes preservando campos essenciais', () => {
    const huge = {
      event: 'message',
      session: 'default',
      me: { id: '5511000000009@c.us' },
      payload: {
        id: 'false_123@lid_ABC',
        from: '123@lid',
        body: 'Olá mundo',
        extra: Array.from({ length: 40 }, () => 'x'.repeat(1_500)),
      },
    };
    const cleaned = sanitizeRawPayload(huge);
    expect(cleaned?._truncated).toBe(true);
    expect((cleaned?.payload as { body?: string })?.body).toBe('Olá mundo');
  });
});

describe('buildMessagePreview', () => {
  it('formata texto, mídia e reações', () => {
    expect(buildMessagePreview({ body: 'Oi, tudo bem?' })).toBe('Oi, tudo bem?');
    expect(
      buildMessagePreview({ hasMedia: true, media: { mimetype: 'image/jpeg' } }),
    ).toBe('[Imagem]');
    expect(
      buildMessagePreview({ hasMedia: true, media: { mimetype: 'audio/ogg' } }),
    ).toBe('[Áudio]');
    expect(buildMessagePreview({ reaction: { text: '👍' } })).toBe('Reação: 👍');
  });
});

describe('recordSystemError', () => {
  it('ignora eventos de reação para não poluir a Central de Erros', async () => {
    const from = vi.fn();
    const db = { from } as unknown as SupabaseClient;

    expect(isIgnoredSystemErrorEvent('message.reaction')).toBe(true);
    expect(isIgnoredSystemErrorEvent('reaction')).toBe(true);
    expect(isIgnoredSystemErrorEvent('message')).toBe(false);
    expect(isIgnoredSystemErrorEvent(null)).toBe(false);

    const res1 = await recordSystemError(db, {
      accountId: 'acc-1',
      category: 'lid_resolution',
      eventType: 'message.reaction',
      senderRef: '5516997222644-1612366296@g.us',
      errorCode: 'missing_sender_id',
      errorMessage: 'Evento sem telefone válido e sem identificador LID para conversão.',
    });
    const res2 = await recordSystemError(db, {
      accountId: 'acc-1',
      category: 'webhook_processing',
      eventType: 'reaction',
      errorCode: 'message_insert_failed',
      errorMessage: 'Falha ao gravar reação',
    });

    expect(res1).toBeNull();
    expect(res2).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it('registra normalmente eventos que não são reação', async () => {
    const single = vi.fn().mockResolvedValue({ data: { id: 'err-42' }, error: null });
    const select = vi.fn().mockReturnValue({ single });
    const insert = vi.fn().mockReturnValue({ select });
    const from = vi.fn().mockReturnValue({ insert });
    const db = { from } as unknown as SupabaseClient;

    const id = await recordSystemError(db, {
      accountId: 'acc-1',
      category: 'lid_resolution',
      eventType: 'message',
      senderRef: '123@lid',
      errorCode: 'lid_not_found',
      errorMessage: 'LID não encontrado',
    });

    expect(id).toBe('err-42');
    expect(from).toHaveBeenCalledWith('adapto_system_errors');
  });
});

describe('retrySystemErrorRecord', () => {
  it('marca como resolved quando reprocessamento tem sucesso', async () => {
    const updateEq2 = vi.fn().mockResolvedValue({ error: null });
    const updateEq1 = vi.fn().mockReturnValue({ eq: updateEq2 });
    const update = vi.fn().mockReturnValue({ eq: updateEq1 });
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'err-1',
        account_id: 'acc-1',
        retry_count: 1,
        raw_payload: { event: 'message' },
      },
      error: null,
    });
    const selectEq2 = vi.fn().mockReturnValue({ maybeSingle });
    const selectEq1 = vi.fn().mockReturnValue({ eq: selectEq2 });
    const select = vi.fn().mockReturnValue({ eq: selectEq1 });
    const from = vi.fn().mockReturnValue({ select, update });
    const db = { from } as unknown as SupabaseClient;

    const result = await retrySystemErrorRecord({
      db,
      accountId: 'acc-1',
      userId: 'user-1',
      errorId: 'err-1',
      reprocess: async () => ({ ok: true }),
    });

    expect(result).toEqual({ found: true, resolved: true });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'resolved',
        retry_count: 2,
        resolved_by: 'user-1',
      }),
    );
  });

  it('incrementa retry_count e preserva status open quando falha de novo', async () => {
    const updateEq2 = vi.fn().mockResolvedValue({ error: null });
    const updateEq1 = vi.fn().mockReturnValue({ eq: updateEq2 });
    const update = vi.fn().mockReturnValue({ eq: updateEq1 });
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'err-1',
        account_id: 'acc-1',
        retry_count: 0,
        raw_payload: { event: 'message' },
      },
      error: null,
    });
    const selectEq2 = vi.fn().mockReturnValue({ maybeSingle });
    const selectEq1 = vi.fn().mockReturnValue({ eq: selectEq2 });
    const select = vi.fn().mockReturnValue({ eq: selectEq1 });
    const from = vi.fn().mockReturnValue({ select, update });
    const db = { from } as unknown as SupabaseClient;

    const result = await retrySystemErrorRecord({
      db,
      accountId: 'acc-1',
      userId: 'user-1',
      errorId: 'err-1',
      reprocess: async () => ({
        ok: false,
        errorCode: 'waha_timeout',
        errorMessage: 'Timeout',
      }),
    });

    expect(result).toEqual({
      found: true,
      resolved: false,
      errorCode: 'waha_timeout',
      errorMessage: 'Timeout',
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        retry_count: 1,
        error_code: 'waha_timeout',
      }),
    );
  });
});
