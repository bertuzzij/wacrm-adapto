import { describe, expect, it } from 'vitest';
import {
  canForwardMessage,
  normalizePhoneTarget,
  previewTextForForwardedMessage,
  sortMessagesForForward,
} from './rules';

function makeMsg(overrides: Partial<Parameters<typeof canForwardMessage>[0]> = {}) {
  return {
    id: 'msg-1',
    content_type: 'text',
    content_text: 'Oi',
    media_url: null,
    message_id: 'false_5511999999999@c.us_3EB0ABC',
    status: 'delivered',
    deleted_at: null,
    created_at: '2026-12-02T12:00:00.000Z',
    ...overrides,
  };
}

describe('canForwardMessage', () => {
  it('permite encaminhar mensagem de texto ou mídia com message_id', () => {
    expect(canForwardMessage(makeMsg())).toBe(true);
    expect(
      canForwardMessage(
        makeMsg({ content_type: 'image', content_text: null, media_url: 'https://x/a.jpg' }),
      ),
    ).toBe(true);
  });

  it('recusa mensagem apagada, em envio ou que falhou', () => {
    expect(canForwardMessage(makeMsg({ content_type: 'deleted' }))).toBe(false);
    expect(
      canForwardMessage(makeMsg({ deleted_at: '2026-12-02T12:05:00.000Z' })),
    ).toBe(false);
    expect(canForwardMessage(makeMsg({ status: 'sending' }))).toBe(false);
    expect(canForwardMessage(makeMsg({ status: 'failed' }))).toBe(false);
  });

  it('recusa mensagem vazia sem message_id nem conteúdo', () => {
    expect(
      canForwardMessage(
        makeMsg({ message_id: null, content_text: '   ', media_url: null }),
      ),
    ).toBe(false);
  });
});

describe('sortMessagesForForward', () => {
  it('ordena em ordem cronológica crescente sem mutar o array original', () => {
    const input = [
      { id: 'c', created_at: '2026-12-02T12:03:00.000Z' },
      { id: 'a', created_at: '2026-12-02T12:01:00.000Z' },
      { id: 'b', created_at: '2026-12-02T12:02:00.000Z' },
    ];
    const sorted = sortMessagesForForward(input);
    expect(sorted.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(input.map((m) => m.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('normalizePhoneTarget', () => {
  it('aceita números formatados e extrai apenas dígitos', () => {
    expect(normalizePhoneTarget('+55 (11) 99999-8888')).toBe('5511999998888');
    expect(normalizePhoneTarget('11999998888')).toBe('11999998888');
  });

  it('recusa textos com letras ou números curtos demais', () => {
    expect(normalizePhoneTarget('João 11999998888')).toBeNull();
    expect(normalizePhoneTarget('12345')).toBeNull();
    expect(normalizePhoneTarget('')).toBeNull();
    expect(normalizePhoneTarget('1234567890123456')).toBeNull();
  });
});

describe('previewTextForForwardedMessage', () => {
  it('prefere content_text e cai no rótulo do tipo quando vazio', () => {
    expect(
      previewTextForForwardedMessage({ content_type: 'image', content_text: 'Foto do pedido' }),
    ).toBe('Foto do pedido');
    expect(previewTextForForwardedMessage({ content_type: 'image', content_text: '' })).toBe(
      '[Imagem]',
    );
    expect(previewTextForForwardedMessage({ content_type: 'audio' })).toBe('[Áudio]');
    expect(previewTextForForwardedMessage({ content_type: 'document' })).toBe('[Documento]');
  });
});
