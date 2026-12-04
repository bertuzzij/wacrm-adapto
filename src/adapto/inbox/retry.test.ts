import { describe, expect, it } from 'vitest';

import {
  RETRY_CONFIRM_AFTER_MS,
  canRetry,
  failedDraftFrom,
  retryNeedsConfirm,
} from './retry';

const failed = {
  id: 'abc',
  status: 'failed' as const,
  content_type: 'text' as const,
  content_text: 'Bom dia',
  reply_to_message_id: null,
  created_at: '2026-11-06T12:00:00Z',
};

describe('canRetry', () => {
  it('permite reenviar mensagem de texto que falhou', () => {
    expect(canRetry(failed)).toBe(true);
  });

  it('recusa mensagem que não falhou', () => {
    expect(canRetry({ ...failed, status: 'sent' })).toBe(false);
    expect(canRetry({ ...failed, status: 'delivered' })).toBe(false);
    expect(canRetry({ ...failed, status: 'sending' })).toBe(false);
  });

  it('recusa mídia sem media_url válido (evita enviar texto vazio ou proxy expirado)', () => {
    expect(canRetry({ ...failed, content_type: 'image' })).toBe(false);
    expect(canRetry({ ...failed, content_type: 'document', media_url: '' })).toBe(false);
    expect(
      canRetry({
        ...failed,
        content_type: 'image',
        media_url: '/api/whatsapp/media/waha_123',
      }),
    ).toBe(false);
  });

  it('permite reenviar mídia quando possui URL pública no Storage', () => {
    const storageUrl = 'https://cdn.example.com/storage/v1/object/public/chat-media/foto.jpg';
    expect(canRetry({ ...failed, content_type: 'image', media_url: storageUrl })).toBe(true);
    expect(canRetry({ ...failed, content_type: 'audio', media_url: storageUrl })).toBe(true);
    expect(canRetry({ ...failed, content_type: 'video', media_url: storageUrl })).toBe(true);
    expect(canRetry({ ...failed, content_type: 'document', media_url: storageUrl })).toBe(true);
  });

  it('recusa template na bolha otimista', () => {
    expect(canRetry({ ...failed, content_type: 'template' })).toBe(false);
  });

  it('recusa texto vazio', () => {
    expect(canRetry({ ...failed, content_text: '' })).toBe(false);
    expect(canRetry({ ...failed, content_text: '   ' })).toBe(false);
    expect(canRetry({ ...failed, content_text: undefined })).toBe(false);
  });
});

describe('failedDraftFrom', () => {
  it('monta o rascunho de texto com citação', () => {
    const draft = failedDraftFrom({
      ...failed,
      reply_to_message_id: 'orig-1',
    } as never);

    expect(draft).toEqual({
      tempId: 'abc',
      kind: 'text',
      text: 'Bom dia',
      replyToId: 'orig-1',
    });
  });

  it('monta o rascunho de mídia preservando mediaUrl e legenda', () => {
    const storageUrl = 'https://cdn.example.com/chat-media/doc.pdf';
    const draft = failedDraftFrom({
      ...failed,
      content_type: 'document',
      content_text: 'contrato.pdf',
      media_url: storageUrl,
      reply_to_message_id: 'orig-2',
    } as never);

    expect(draft).toEqual({
      tempId: 'abc',
      kind: 'document',
      text: 'contrato.pdf',
      mediaUrl: storageUrl,
      replyToId: 'orig-2',
    });
  });

  it('devolve null quando não é reenviável', () => {
    expect(failedDraftFrom({ ...failed, status: 'sent' } as never)).toBeNull();
  });
});

describe('retryNeedsConfirm', () => {
  const base = { created_at: '2026-11-06T12:00:00Z' };
  const t0 = new Date(base.created_at).getTime();

  it('não pede confirmação dentro da janela', () => {
    expect(retryNeedsConfirm(base, t0 + 5_000)).toBe(false);
    expect(retryNeedsConfirm(base, t0 + RETRY_CONFIRM_AFTER_MS - 1)).toBe(false);
  });

  it('pede confirmação depois da janela', () => {
    expect(retryNeedsConfirm(base, t0 + RETRY_CONFIRM_AFTER_MS + 1)).toBe(true);
    expect(retryNeedsConfirm(base, t0 + 3_600_000)).toBe(true);
  });

  it('pede confirmação quando a data é inválida', () => {
    expect(retryNeedsConfirm({ created_at: 'nao-e-data' }, t0)).toBe(true);
  });
});
