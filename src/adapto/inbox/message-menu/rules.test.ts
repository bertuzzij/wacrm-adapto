import { describe, expect, it } from 'vitest';
import {
  getAvailableMessageActions,
  hasAnyMessageAction,
} from './rules';

const NOW = Date.parse('2026-12-03T15:00:00.000Z');
const FIVE_MIN_AGO = '2026-12-03T14:55:00.000Z';
const TWENTY_MIN_AGO = '2026-12-03T14:40:00.000Z';

describe('getAvailableMessageActions', () => {
  it('libera todas as ações para mensagem de texto enviada pelo agente há 5 min', () => {
    const caps = getAvailableMessageActions({
      message: {
        id: 'msg-1',
        sender_type: 'agent',
        content_type: 'text',
        content_text: 'Olá, tudo bem?',
        message_id: 'true_5511999999999@c.us_3EB0ABC',
        status: 'sent',
        deleted_at: null,
        created_at: FIVE_MIN_AGO,
        media_url: undefined,
      },
      hasEditHandler: true,
      hasForwardHandler: true,
      hasCreateTaskHandler: true,
      nowMs: NOW,
    });

    expect(caps).toEqual({
      canReact: true,
      canReply: true,
      canCopy: true,
      canForward: true,
      canCreateTask: true,
      canEdit: true,
      canDelete: true,
    });
    expect(hasAnyMessageAction(caps)).toBe(true);
  });

  it('bloqueia edição após 15 minutos mas mantém apagar e demais ações', () => {
    const caps = getAvailableMessageActions({
      message: {
        id: 'msg-2',
        sender_type: 'agent',
        content_type: 'text',
        content_text: 'Mensagem antiga',
        message_id: 'true_5511999999999@c.us_3EB0OLD',
        status: 'read',
        deleted_at: null,
        created_at: TWENTY_MIN_AGO,
        media_url: undefined,
      },
      hasEditHandler: true,
      hasForwardHandler: true,
      nowMs: NOW,
    });

    expect(caps.canEdit).toBe(false);
    expect(caps.canDelete).toBe(true);
    expect(caps.canReply).toBe(true);
    expect(caps.canCopy).toBe(true);
  });

  it('não permite editar nem apagar mensagens recebidas do cliente', () => {
    const caps = getAvailableMessageActions({
      message: {
        id: 'msg-3',
        sender_type: 'customer',
        content_type: 'text',
        content_text: 'Oi!',
        message_id: 'false_5511999999999@c.us_3EB0CUST',
        status: 'delivered',
        deleted_at: null,
        created_at: FIVE_MIN_AGO,
        media_url: undefined,
      },
      hasEditHandler: true,
      hasForwardHandler: true,
      nowMs: NOW,
    });

    expect(caps.canEdit).toBe(false);
    expect(caps.canDelete).toBe(false);
    expect(caps.canReply).toBe(true);
    expect(caps.canCopy).toBe(true);
    expect(caps.canReact).toBe(true);
  });

  it('oculta copiar quando mensagem de mídia não tem legenda', () => {
    const caps = getAvailableMessageActions({
      message: {
        id: 'msg-4',
        sender_type: 'agent',
        content_type: 'audio',
        content_text: undefined,
        message_id: 'true_5511999999999@c.us_3EB0AUD',
        status: 'sent',
        deleted_at: null,
        created_at: FIVE_MIN_AGO,
        media_url: 'https://example.com/audio.ogg',
      },
      hasEditHandler: true,
      hasForwardHandler: true,
      nowMs: NOW,
    });

    expect(caps.canCopy).toBe(false);
    expect(caps.canEdit).toBe(false);
    expect(caps.canDelete).toBe(true);
  });

  it('bloqueia todas as ações para mensagem apagada', () => {
    const caps = getAvailableMessageActions({
      message: {
        id: 'msg-5',
        sender_type: 'agent',
        content_type: 'deleted',
        content_text: undefined,
        message_id: 'true_5511999999999@c.us_3EB0DEL',
        status: 'sent',
        deleted_at: FIVE_MIN_AGO,
        created_at: FIVE_MIN_AGO,
        media_url: undefined,
      },
      hasEditHandler: true,
      hasForwardHandler: true,
      hasCreateTaskHandler: true,
      nowMs: NOW,
    });

    expect(caps.canCreateTask).toBe(false);
    expect(hasAnyMessageAction(caps)).toBe(false);
  });
});
