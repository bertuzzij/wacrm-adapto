import { describe, expect, it } from 'vitest';
import {
  WHATSAPP_EDIT_WINDOW_MS,
  canEditMessage,
  editMessageRejectReason,
  parseWahaEditEvent,
} from './edit-message';

const BASE_TIME = Date.parse('2026-12-02T12:00:00.000Z');

function baseMessage(overrides: Partial<Parameters<typeof canEditMessage>[0]> = {}) {
  return {
    sender_type: 'agent',
    content_type: 'text',
    content_text: 'Olá',
    message_id: 'true_5511999999999@c.us_3EB0ABC123',
    status: 'sent',
    deleted_at: null,
    created_at: new Date(BASE_TIME).toISOString(),
    ...overrides,
  };
}

describe('edit-message rules', () => {
  it('permite editar mensagem de texto própria dentro dos 15 minutos', () => {
    const msg = baseMessage();
    expect(canEditMessage(msg, BASE_TIME + 5 * 60 * 1000)).toBe(true);
    expect(canEditMessage(msg, BASE_TIME + WHATSAPP_EDIT_WINDOW_MS)).toBe(true);
    expect(editMessageRejectReason(msg, BASE_TIME + 1000)).toBeNull();
  });

  it('permite editar mensagem do bot dentro dos 15 minutos', () => {
    const msg = baseMessage({ sender_type: 'bot' });
    expect(canEditMessage(msg, BASE_TIME + 60_000)).toBe(true);
  });

  it('recusa mensagem após 15 minutos', () => {
    const msg = baseMessage();
    expect(
      editMessageRejectReason(msg, BASE_TIME + WHATSAPP_EDIT_WINDOW_MS + 1),
    ).toBe('window_expired');
    expect(canEditMessage(msg, BASE_TIME + WHATSAPP_EDIT_WINDOW_MS + 1)).toBe(
      false,
    );
  });

  it('recusa mensagem de cliente', () => {
    const msg = baseMessage({ sender_type: 'customer' });
    expect(editMessageRejectReason(msg, BASE_TIME + 1000)).toBe('customer');
  });

  it('recusa mensagem ainda não enviada ou que falhou', () => {
    expect(
      editMessageRejectReason(baseMessage({ message_id: null }), BASE_TIME),
    ).toBe('not_sent');
    expect(
      editMessageRejectReason(baseMessage({ status: 'sending' }), BASE_TIME),
    ).toBe('not_sent');
    expect(
      editMessageRejectReason(baseMessage({ status: 'failed' }), BASE_TIME),
    ).toBe('not_sent');
  });

  it('recusa mensagem apagada', () => {
    expect(
      editMessageRejectReason(
        baseMessage({ content_type: 'deleted', deleted_at: new Date(BASE_TIME).toISOString() }),
        BASE_TIME,
      ),
    ).toBe('deleted');
  });

  it('recusa tipos diferentes de texto', () => {
    for (const type of ['image', 'video', 'audio', 'document', 'location', 'template', 'interactive']) {
      expect(
        editMessageRejectReason(baseMessage({ content_type: type }), BASE_TIME),
      ).toBe('unsupported_type');
    }
  });
});

describe('parseWahaEditEvent', () => {
  it('reconstrói o message_id completo a partir do stanza em chat individual', () => {
    const parsed = parseWahaEditEvent({
      id: 'false_5511999999999@c.us_ACTIONID999',
      editedMessageId: '3EB0ORIGINAL',
      body: '  Texto corrigido  ',
      fromMe: false,
      from: '5511999999999@c.us',
      timestamp: 1796212800,
    });
    expect(parsed).toEqual({
      candidateMessageIds: ['false_5511999999999@c.us_3EB0ORIGINAL'],
      stanzaId: '3EB0ORIGINAL',
      newText: 'Texto corrigido',
      editedAt: new Date(1796212800 * 1000).toISOString(),
    });
  });

  it('normaliza id de grupo removendo o 4º segmento de participante', () => {
    const parsed = parseWahaEditEvent({
      id: 'true_120363000000@g.us_ACTION123_5511999999999@c.us',
      editedMessageId: '3EB0GROUPORIG',
      body: 'Editado no grupo',
      fromMe: true,
      from: '120363000000@g.us',
      timestamp: 1796212800,
    });
    expect(parsed?.candidateMessageIds).toContain(
      'true_120363000000@g.us_3EB0GROUPORIG',
    );
    expect(parsed?.stanzaId).toBe('3EB0GROUPORIG');
  });

  it('aceita editedMessageId já serializado', () => {
    const parsed = parseWahaEditEvent({
      editedMessageId: 'true_5511999999999@c.us_3EB0SERIAL',
      body: 'Atualizado',
    });
    expect(parsed?.candidateMessageIds).toContain(
      'true_5511999999999@c.us_3EB0SERIAL',
    );
    expect(parsed?.stanzaId).toBe('3EB0SERIAL');
  });

  it('retorna null quando falta texto ou editedMessageId', () => {
    expect(parseWahaEditEvent({ editedMessageId: 'ABC', body: '   ' })).toBeNull();
    expect(parseWahaEditEvent({ body: 'Oi' })).toBeNull();
    expect(parseWahaEditEvent(null)).toBeNull();
  });
});
