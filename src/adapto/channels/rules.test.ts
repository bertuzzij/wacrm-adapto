import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  accountIdFromComposioUserId,
  composioUserIdForAccount,
  computeInstagramWindow,
  INSTAGRAM_WINDOW_MS,
  instagramMessagePreview,
  parseComposioComments,
  parseComposioConversations,
  parseComposioMediaList,
  parseComposioMessages,
  parseComposioProfile,
  signOAuthState,
  verifyComposioWebhookSignature,
  verifyOAuthState,
} from './rules';

describe('channels/rules — tenant identity', () => {
  it('round-trips account id <-> composio user id', () => {
    const uid = composioUserIdForAccount('acc-123');
    expect(uid).toBe('account:acc-123');
    expect(accountIdFromComposioUserId(uid)).toBe('acc-123');
    expect(accountIdFromComposioUserId('other:acc-123')).toBeNull();
    expect(accountIdFromComposioUserId(null)).toBeNull();
  });
});

describe('channels/rules — 24h Instagram DM window', () => {
  const now = Date.parse('2026-12-07T12:00:00.000Z');

  it('returns open when inbound was 1 hour ago', () => {
    const res = computeInstagramWindow('2026-12-07T11:00:00.000Z', now);
    expect(res.status).toBe('open');
    expect(res.canReply).toBe(true);
    expect(res.remainingMs).toBe(INSTAGRAM_WINDOW_MS - 3_600_000);
  });

  it('returns closing_soon when less than 2 hours remain', () => {
    const res = computeInstagramWindow('2026-12-06T13:00:00.000Z', now);
    expect(res.status).toBe('closing_soon');
    expect(res.canReply).toBe(true);
  });

  it('returns expired after 24 hours', () => {
    const res = computeInstagramWindow('2026-12-06T11:59:00.000Z', now);
    expect(res.status).toBe('expired');
    expect(res.canReply).toBe(false);
    expect(res.remainingMs).toBe(0);
  });

  it('returns unknown when lastInboundAt is missing', () => {
    const res = computeInstagramWindow(null, now);
    expect(res.status).toBe('unknown');
    expect(res.canReply).toBe(true);
  });
});

describe('channels/rules — OAuth state HMAC & webhook signature', () => {
  const secret = 'test-secret-key-32-chars-minimum';

  it('signs and verifies a valid state payload', () => {
    const now = 1_700_000_000_000;
    const token = signOAuthState(
      {
        accountId: 'acc-1',
        userId: 'usr-1',
        channel: 'instagram',
        returnTo: '/instagram',
        issuedAt: now,
      },
      secret,
    );

    const verified = verifyOAuthState(token, secret, now + 5_000);
    expect(verified).toEqual({
      accountId: 'acc-1',
      userId: 'usr-1',
      channel: 'instagram',
      returnTo: '/instagram',
      issuedAt: now,
    });
  });

  it('rejects tampered or expired state tokens', () => {
    const now = 1_700_000_000_000;
    const token = signOAuthState(
      {
        accountId: 'acc-1',
        userId: 'usr-1',
        channel: 'instagram',
        returnTo: '/instagram',
        issuedAt: now,
      },
      secret,
    );

    expect(verifyOAuthState(`${token}x`, secret, now + 1_000)).toBeNull();
    expect(verifyOAuthState(token, 'wrong-secret', now + 1_000)).toBeNull();
    expect(
      verifyOAuthState(token, secret, now + 20 * 60 * 1000),
    ).toBeNull();
  });

  it('verifies Composio webhook signatures in sha256=hex and raw hex formats', () => {
    const body = JSON.stringify({ type: 'instagram.dm', data: { id: 'm1' } });
    const hex = createHmac('sha256', secret).update(body).digest('hex');

    expect(verifyComposioWebhookSignature(body, `sha256=${hex}`, secret)).toBe(
      true,
    );
    expect(verifyComposioWebhookSignature(body, hex, secret)).toBe(true);
    expect(verifyComposioWebhookSignature(body, 'sha256=deadbeef', secret)).toBe(
      false,
    );
  });
});

describe('channels/rules — Composio Instagram parsers', () => {
  it('parses business profile from wrapped Composio response', () => {
    const profile = parseComposioProfile({
      data: {
        id: '17841400001',
        username: '@minhaloja',
        name: 'Minha Loja',
        profile_picture_url: 'https://cdn.example.com/pic.jpg',
      },
    });
    expect(profile).toEqual({
      externalAccountId: '17841400001',
      username: 'minhaloja',
      displayName: 'Minha Loja',
      avatarUrl: 'https://cdn.example.com/pic.jpg',
    });
  });

  it('parses conversations and separates customer vs business messages', () => {
    const raw = {
      data: {
        data: [
          {
            id: 'thread_abc',
            updated_time: '2026-12-07T10:05:00Z',
            participants: {
              data: [
                { id: 'biz_1', username: 'minhaloja', name: 'Minha Loja' },
                { id: 'cust_9', username: 'joaosilva', name: 'João Silva' },
              ],
            },
            messages: {
              data: [
                {
                  id: 'm_2',
                  message: 'Olá João! Como posso ajudar?',
                  from: { id: 'biz_1', username: 'minhaloja' },
                  created_time: '2026-12-07T10:05:00Z',
                },
                {
                  id: 'm_1',
                  message: 'Oi, tem o produto X?',
                  from: { id: 'cust_9', username: 'joaosilva' },
                  created_time: '2026-12-07T10:00:00Z',
                },
              ],
            },
          },
        ],
      },
    };

    const convs = parseComposioConversations(raw, 'biz_1', 'minhaloja');
    expect(convs).toHaveLength(1);
    expect(convs[0].externalThreadId).toBe('thread_abc');
    expect(convs[0].participantIgId).toBe('cust_9');
    expect(convs[0].participantUsername).toBe('joaosilva');
    expect(convs[0].messages).toHaveLength(2);
    expect(convs[0].messages[0].externalMessageId).toBe('m_1');
    expect(convs[0].messages[0].senderType).toBe('customer');
    expect(convs[0].messages[1].externalMessageId).toBe('m_2');
    expect(convs[0].messages[1].senderType).toBe('agent');
  });

  it('parses image attachments and story replies', () => {
    const msgs = parseComposioMessages(
      {
        data: [
          {
            id: 'img_1',
            from: { id: 'cust_9' },
            created_time: '2026-12-07T10:10:00Z',
            attachments: {
              data: [
                {
                  mime_type: 'image/jpeg',
                  image_data: { url: 'https://cdn.ig/photo.jpg' },
                },
              ],
            },
          },
          {
            id: 'story_1',
            message: 'Adorei esse story!',
            from: { id: 'cust_9' },
            created_time: '2026-12-07T10:11:00Z',
            story: {
              reply_to: { link: 'https://instagram.com/stories/123' },
            },
          },
        ],
      },
      'biz_1',
    );

    expect(msgs[0].contentType).toBe('image');
    expect(msgs[0].mediaUrl).toBe('https://cdn.ig/photo.jpg');
    expect(msgs[1].contentType).toBe('story_reply');
    expect(msgs[1].contentText).toBe('Adorei esse story!');
    expect(instagramMessagePreview('image', null)).toBe('[Imagem]');
  });

  it('parses media list and comments', () => {
    const media = parseComposioMediaList({
      data: [
        {
          id: 'media_1',
          caption: 'Lançamento da semana',
          permalink: 'https://instagram.com/p/abc/',
          media_url: 'https://cdn.ig/post.jpg',
          media_type: 'IMAGE',
          timestamp: '2026-12-06T18:00:00Z',
        },
      ],
    });
    expect(media).toHaveLength(1);
    expect(media[0].mediaId).toBe('media_1');

    const comments = parseComposioComments(
      {
        data: [
          {
            id: 'c_1',
            text: 'Qual o valor?',
            username: 'maria',
            from: { id: 'u_2', username: 'maria' },
            timestamp: '2026-12-07T09:00:00Z',
          },
          {
            id: 'c_2',
            text: 'Te enviei no direct!',
            username: 'minhaloja',
            from: { id: 'biz_1', username: 'minhaloja' },
            timestamp: '2026-12-07T09:05:00Z',
          },
        ],
      },
      'biz_1',
      'minhaloja',
    );

    expect(comments).toHaveLength(2);
    expect(comments[0].isFromBusiness).toBe(false);
    expect(comments[1].isFromBusiness).toBe(true);
  });
});
