import { describe, expect, it } from 'vitest';

import type { QueueItem } from '@/lib/dashboard/overview';
import {
  canToggleReplyQueueView,
  defaultReplyQueueView,
  hiddenUnansweredCount,
  resolveReplyQueue,
  shouldShowQueueWindowBadge,
  showWindowClosingCard,
  waitingQueueHref,
} from './dashboard-rules';

const queueItem = (id: string): QueueItem => ({
  conversationId: id,
  contactName: `Lead ${id}`,
  contactPhone: '5511999999999',
  avatarUrl: null,
  preview: 'Olá',
  waitingSince: '2026-12-07T09:00:00Z',
  windowClosesAt: '2026-12-08T09:00:00Z',
  assignedAgentId: null,
  handedOff: false,
});

const baseAttention = {
  waiting: 0,
  oldestWaitingSince: null,
  waitingOverTarget: 0,
  unassigned: 0,
  windowsClosing: 0,
  failed: 0,
  failedMessages: [],
  queue: [] as QueueItem[],
};

describe('showWindowClosingCard', () => {
  it('mostra quando a janela de 24h está ativa ou ausente (payload legado)', () => {
    expect(showWindowClosingCard(true)).toBe(true);
    expect(showWindowClosingCard(undefined)).toBe(true);
  });

  it('esconde quando a janela de 24h está desligada (modo WAHA)', () => {
    expect(showWindowClosingCard(false)).toBe(false);
  });
});

describe('shouldShowQueueWindowBadge', () => {
  it('nunca mostra selo de janela quando enforceMessagingWindow é false', () => {
    expect(shouldShowQueueWindowBadge(false, 45, 120)).toBe(false);
    expect(shouldShowQueueWindowBadge(false, 1, 120)).toBe(false);
  });

  it('mostra dentro do limite quando a janela está ativa ou ausente', () => {
    expect(shouldShowQueueWindowBadge(true, 45, 120)).toBe(true);
    expect(shouldShowQueueWindowBadge(true, 120, 120)).toBe(true);
    expect(shouldShowQueueWindowBadge(undefined, 30, 120)).toBe(true);
  });

  it('esconde quando já expirou ou falta mais que o limite', () => {
    expect(shouldShowQueueWindowBadge(true, 0, 120)).toBe(false);
    expect(shouldShowQueueWindowBadge(true, -10, 120)).toBe(false);
    expect(shouldShowQueueWindowBadge(true, 121, 120)).toBe(false);
  });
});

describe('waitingQueueHref', () => {
  it('leva para /inbox?filter=unread quando a regra de não lidas está ativa', () => {
    expect(waitingQueueHref(true)).toBe('/inbox?filter=unread');
  });

  it('mantém /inbox?filter=waiting quando desligada ou ausente', () => {
    expect(waitingQueueHref(false)).toBe('/inbox?filter=waiting');
    expect(waitingQueueHref(undefined)).toBe('/inbox?filter=waiting');
  });
});

describe('defaultReplyQueueView', () => {
  it('usa unread quando waitingOnlyUnread é true e unanswered caso contrário', () => {
    expect(defaultReplyQueueView(true)).toBe('unread');
    expect(defaultReplyQueueView(false)).toBe('unanswered');
    expect(defaultReplyQueueView(undefined)).toBe('unanswered');
  });
});

describe('canToggleReplyQueueView', () => {
  it('habilita apenas quando waitingOnlyUnread é true e queueUnanswered veio no payload', () => {
    expect(
      canToggleReplyQueueView({
        waitingOnlyUnread: true,
        attention: { ...baseAttention, queueUnanswered: [queueItem('c1')] },
      }),
    ).toBe(true);
    expect(
      canToggleReplyQueueView({
        waitingOnlyUnread: true,
        attention: { ...baseAttention, queueUnanswered: [] },
      }),
    ).toBe(true);
    expect(
      canToggleReplyQueueView({
        waitingOnlyUnread: true,
        attention: { ...baseAttention },
      }),
    ).toBe(false);
    expect(
      canToggleReplyQueueView({
        waitingOnlyUnread: false,
        attention: { ...baseAttention, queueUnanswered: [queueItem('c1')] },
      }),
    ).toBe(false);
  });
});

describe('hiddenUnansweredCount', () => {
  it('calcula quantas conversas lidas sem resposta estão fora da contagem de não lidas', () => {
    expect(
      hiddenUnansweredCount({
        waitingOnlyUnread: true,
        attention: { ...baseAttention, waiting: 0, waitingUnanswered: 7 },
      }),
    ).toBe(7);
    expect(
      hiddenUnansweredCount({
        waitingOnlyUnread: true,
        attention: { ...baseAttention, waiting: 2, waitingUnanswered: 5 },
      }),
    ).toBe(3);
    expect(
      hiddenUnansweredCount({
        waitingOnlyUnread: true,
        attention: { ...baseAttention, waiting: 4, waitingUnanswered: 2 },
      }),
    ).toBe(0);
    expect(
      hiddenUnansweredCount({
        waitingOnlyUnread: false,
        attention: { ...baseAttention, waiting: 0, waitingUnanswered: 7 },
      }),
    ).toBe(0);
    expect(
      hiddenUnansweredCount({
        waitingOnlyUnread: true,
        attention: { ...baseAttention, waiting: 0 },
      }),
    ).toBe(0);
  });
});

describe('resolveReplyQueue', () => {
  it('retorna queueUnanswered e link waiting quando o usuário alterna para unanswered', () => {
    const unreadItem = queueItem('u1');
    const readItem = queueItem('r1');
    const data = {
      waitingOnlyUnread: true,
      attention: {
        ...baseAttention,
        queue: [unreadItem],
        queueUnanswered: [readItem, unreadItem],
      },
    };

    expect(resolveReplyQueue(data, 'unread')).toEqual({
      items: [unreadItem],
      inboxHref: '/inbox?filter=unread',
    });
    expect(resolveReplyQueue(data, 'unanswered')).toEqual({
      items: [readItem, unreadItem],
      inboxHref: '/inbox?filter=waiting',
    });
  });

  it('mantém queue padrão quando waitingOnlyUnread é false ou payload é legado', () => {
    const item = queueItem('c1');
    expect(
      resolveReplyQueue(
        { waitingOnlyUnread: false, attention: { ...baseAttention, queue: [item] } },
        'unanswered',
      ),
    ).toEqual({
      items: [item],
      inboxHref: '/inbox?filter=waiting',
    });
  });
});
