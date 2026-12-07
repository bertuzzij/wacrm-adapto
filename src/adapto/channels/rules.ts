// ============================================================
// Regras puras do módulo Multi-Channel / Instagram (Composio).
// Sem I/O nem dependência de SDK — 100% testáveis em Vitest.
// ============================================================

import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  InstagramMessageContentType,
  InstagramWindowState,
  ParsedInstagramComment,
  ParsedInstagramConversation,
  ParsedInstagramMedia,
  ParsedInstagramMessage,
  ParsedInstagramProfile,
} from './types';

export const INSTAGRAM_WINDOW_MS = 24 * 60 * 60 * 1000;
export const INSTAGRAM_CLOSING_SOON_MS = 2 * 60 * 60 * 1000;
export const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

/**
 * Identificador multi-tenant determinístico no Composio.
 * Cada conta (instituição) do CRM tem seu próprio espaço isolado.
 */
export function composioUserIdForAccount(accountId: string): string {
  return `account:${accountId.trim()}`;
}

/**
 * Extrai o `accountId` a partir de um `composioUserId` gerado por
 * `composioUserIdForAccount`. Retorna null se não seguir o padrão.
 */
export function accountIdFromComposioUserId(
  composioUserId: string | null | undefined,
): string | null {
  if (!composioUserId) return null;
  const trimmed = composioUserId.trim();
  if (!trimmed.startsWith('account:')) return null;
  const id = trimmed.slice('account:'.length).trim();
  return id.length > 0 ? id : null;
}

/**
 * Calcula o estado da janela de 24h da Meta para respostas em DM do Instagram.
 * A Meta permite responder livremente por até 24h após a última mensagem
 * enviada pelo cliente.
 */
export function computeInstagramWindow(
  lastInboundAt: string | null | undefined,
  nowMs: number = Date.now(),
): InstagramWindowState {
  if (!lastInboundAt) {
    return {
      status: 'unknown',
      canReply: true,
      expiresAt: null,
      remainingMs: null,
    };
  }

  const inboundMs = Date.parse(lastInboundAt);
  if (!Number.isFinite(inboundMs)) {
    return {
      status: 'unknown',
      canReply: true,
      expiresAt: null,
      remainingMs: null,
    };
  }

  const expiresMs = inboundMs + INSTAGRAM_WINDOW_MS;
  const remainingMs = expiresMs - nowMs;

  if (remainingMs <= 0) {
    return {
      status: 'expired',
      canReply: false,
      expiresAt: new Date(expiresMs).toISOString(),
      remainingMs: 0,
    };
  }

  return {
    status: remainingMs <= INSTAGRAM_CLOSING_SOON_MS ? 'closing_soon' : 'open',
    canReply: true,
    expiresAt: new Date(expiresMs).toISOString(),
    remainingMs,
  };
}

// ============================================================
// Estado assinado (HMAC-SHA256) para o callback OAuth
// ============================================================

export interface OAuthStatePayload {
  accountId: string;
  userId: string;
  channel: 'instagram';
  returnTo: string;
  issuedAt: number;
}

function hmacHex(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function signOAuthState(
  payload: OAuthStatePayload,
  secret: string,
): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  const sig = hmacHex(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(
  token: string | null | undefined,
  secret: string,
  nowMs: number = Date.now(),
  maxAgeMs: number = OAUTH_STATE_TTL_MS,
): OAuthStatePayload | null {
  if (!token || !secret) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return null;

  const encoded = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const expectedSig = hmacHex(encoded, secret);

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<OAuthStatePayload>;

    if (
      typeof parsed.accountId !== 'string' ||
      !parsed.accountId ||
      typeof parsed.userId !== 'string' ||
      !parsed.userId ||
      parsed.channel !== 'instagram' ||
      typeof parsed.issuedAt !== 'number'
    ) {
      return null;
    }

    if (nowMs - parsed.issuedAt > maxAgeMs || parsed.issuedAt > nowMs + 60_000) {
      return null;
    }

    const returnTo =
      typeof parsed.returnTo === 'string' && parsed.returnTo.startsWith('/')
        ? parsed.returnTo
        : '/instagram';

    return {
      accountId: parsed.accountId,
      userId: parsed.userId,
      channel: 'instagram',
      returnTo,
      issuedAt: parsed.issuedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Valida assinatura HMAC-SHA256 de webhooks enviados pelo Composio.
 * Aceita formato `sha256=<hex>`, `v1,<base64>` ou `<hex>` puro.
 */
export function verifyComposioWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!signatureHeader || !secret) return false;
  const cleanHeader = signatureHeader.trim();
  if (!cleanHeader) return false;

  const candidates: string[] = [];
  const hexDigest = createHmac('sha256', secret).update(rawBody).digest('hex');
  const b64Digest = createHmac('sha256', secret)
    .update(rawBody)
    .digest('base64');

  candidates.push(hexDigest, `sha256=${hexDigest}`, b64Digest, `v1,${b64Digest}`);

  const providedBuf = Buffer.from(cleanHeader, 'utf8');
  return candidates.some((candidate) => {
    const expectedBuf = Buffer.from(candidate, 'utf8');
    return (
      providedBuf.length === expectedBuf.length &&
      timingSafeEqual(providedBuf, expectedBuf)
    );
  });
}

// ============================================================
// Helpers defensivos para payloads Composio / Instagram Graph API
// ============================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function cleanHandle(value: string | null): string | null {
  if (!value) return null;
  const cleaned = value.replace(/^@+/, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function safeIsoDate(value: unknown): string | null {
  const raw = asString(value);
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  const num = Number(raw);
  if (Number.isFinite(num) && num > 1_000_000_000) {
    const millis = num < 10_000_000_000 ? num * 1000 : num;
    return new Date(millis).toISOString();
  }
  return null;
}

/**
 * Desembrulha envelopes comuns do Composio (`{ data: ... }`, `{ response_data: ... }`, etc.).
 */
export function unwrapComposioData(raw: unknown): unknown {
  let current = raw;
  for (let depth = 0; depth < 4; depth++) {
    const rec = asRecord(current);
    if (!rec) break;
    if ('response_data' in rec && rec.response_data != null) {
      current = rec.response_data;
      continue;
    }
    if ('data' in rec && rec.data != null && !Array.isArray(rec.data)) {
      const inner = asRecord(rec.data);
      if (
        inner &&
        ('data' in inner ||
          'conversations' in inner ||
          'messages' in inner ||
          'comments' in inner ||
          'id' in inner ||
          'username' in inner)
      ) {
        current = inner;
        continue;
      }
    }
    break;
  }
  return current;
}

function extractArray(raw: unknown, preferredKeys: string[]): unknown[] {
  const unwrapped = unwrapComposioData(raw);
  if (Array.isArray(unwrapped)) return unwrapped;
  const rec = asRecord(unwrapped);
  if (!rec) return [];

  for (const key of preferredKeys) {
    const candidate = rec[key];
    if (Array.isArray(candidate)) return candidate;
    const nested = asRecord(candidate);
    if (nested && Array.isArray(nested.data)) return nested.data;
  }

  if (Array.isArray(rec.data)) return rec.data;
  if (Array.isArray(rec.items)) return rec.items;
  return [];
}

/**
 * Extrai perfil da conta profissional conectada.
 */
export function parseComposioProfile(raw: unknown): ParsedInstagramProfile {
  const unwrapped = unwrapComposioData(raw);
  const rec = asRecord(unwrapped);
  if (!rec) {
    return {
      externalAccountId: null,
      username: null,
      displayName: null,
      avatarUrl: null,
    };
  }

  const userNode =
    asRecord(rec.user) ?? asRecord(rec.profile) ?? asRecord(rec.account) ?? rec;

  const externalAccountId =
    asString(userNode.user_id) ??
    asString(userNode.ig_user_id) ??
    asString(userNode.id);
  const username = cleanHandle(asString(userNode.username));
  const displayName =
    asString(userNode.name) ?? (username ? `@${username}` : null);
  const avatarUrl =
    asString(userNode.profile_picture_url) ?? asString(userNode.avatar_url);

  return {
    externalAccountId,
    username,
    displayName,
    avatarUrl,
  };
}

/**
 * Extrai anexo/tipo de conteúdo de uma mensagem da Graph API do Instagram.
 */
function parseMessageAttachments(msgRec: Record<string, unknown>): {
  contentType: InstagramMessageContentType;
  mediaUrl: string | null;
  mediaType: string | null;
  extraMeta: Record<string, unknown>;
} {
  const story = asRecord(msgRec.story);
  if (story) {
    const replyTo = asRecord(story.reply_to);
    const mention = asRecord(story.mention);
    const storyLink =
      asString(replyTo?.link) ??
      asString(mention?.link) ??
      asString(story.link);
    return {
      contentType: 'story_reply',
      mediaUrl: storyLink,
      mediaType: 'story',
      extraMeta: { story },
    };
  }

  const shares = extractArray(msgRec.shares, ['data']);
  if (shares.length > 0) {
    const firstShare = asRecord(shares[0]);
    const shareLink = asString(firstShare?.link);
    return {
      contentType: 'share',
      mediaUrl: shareLink,
      mediaType: 'share',
      extraMeta: { share: firstShare },
    };
  }

  const attachments = extractArray(msgRec.attachments, ['data']);
  if (attachments.length > 0) {
    const first = asRecord(attachments[0]);
    const mimeType = asString(first?.mime_type);
    const imageData = asRecord(first?.image_data);
    const videoData = asRecord(first?.video_data);
    const audioData = asRecord(first?.audio_data);
    const payload = asRecord(first?.payload);

    const url =
      asString(imageData?.url) ??
      asString(videoData?.url) ??
      asString(audioData?.url) ??
      asString(payload?.url) ??
      asString(first?.file_url) ??
      asString(first?.url);

    const rawType = (asString(first?.type) ?? mimeType ?? '').toLowerCase();

    if (imageData || rawType.includes('image')) {
      return {
        contentType: 'image',
        mediaUrl: url,
        mediaType: mimeType ?? 'image/jpeg',
        extraMeta: { attachment: first },
      };
    }
    if (videoData || rawType.includes('video')) {
      return {
        contentType: 'video',
        mediaUrl: url,
        mediaType: mimeType ?? 'video/mp4',
        extraMeta: { attachment: first },
      };
    }
    if (audioData || rawType.includes('audio')) {
      return {
        contentType: 'audio',
        mediaUrl: url,
        mediaType: mimeType ?? 'audio/mpeg',
        extraMeta: { attachment: first },
      };
    }
    if (url) {
      return {
        contentType: 'share',
        mediaUrl: url,
        mediaType: mimeType,
        extraMeta: { attachment: first },
      };
    }
  }

  return {
    contentType: 'text',
    mediaUrl: null,
    mediaType: null,
    extraMeta: {},
  };
}

/**
 * Converte a lista de mensagens retornada por `INSTAGRAM_LIST_ALL_MESSAGES`
 * ou embutida em uma conversa.
 */
export function parseComposioMessages(
  raw: unknown,
  businessAccountId: string | null | undefined,
  businessUsername?: string | null,
): ParsedInstagramMessage[] {
  const rows = extractArray(raw, ['messages', 'data']);
  const bizId = asString(businessAccountId);
  const bizHandle = cleanHandle(asString(businessUsername))?.toLowerCase();

  const parsed: ParsedInstagramMessage[] = [];

  for (const item of rows) {
    const rec = asRecord(item);
    if (!rec) continue;

    const externalMessageId =
      asString(rec.id) ?? asString(rec.message_id) ?? asString(rec.mid);
    if (!externalMessageId) continue;

    const fromRec = asRecord(rec.from) ?? asRecord(rec.sender);
    const senderIgId =
      asString(fromRec?.id) ?? asString(rec.sender_id) ?? asString(rec.from_id);
    const senderUsername = cleanHandle(
      asString(fromRec?.username) ?? asString(rec.sender_username),
    );
    const senderName =
      asString(fromRec?.name) ??
      asString(rec.sender_name) ??
      (senderUsername ? `@${senderUsername}` : null);

    const isFromBusiness =
      (bizId !== null && senderIgId === bizId) ||
      (bizHandle !== undefined &&
        senderUsername !== null &&
        senderUsername.toLowerCase() === bizHandle);

    const text =
      asString(rec.message) ?? asString(rec.text) ?? asString(rec.body);
    const { contentType, mediaUrl, mediaType, extraMeta } =
      parseMessageAttachments(rec);

    const finalContentType: InstagramMessageContentType =
      contentType !== 'text'
        ? contentType
        : text
          ? 'text'
          : 'unsupported';

    const sentAt =
      safeIsoDate(rec.created_time) ??
      safeIsoDate(rec.timestamp) ??
      safeIsoDate(rec.created_at) ??
      new Date().toISOString();

    parsed.push({
      externalMessageId,
      senderType: isFromBusiness ? 'agent' : 'customer',
      senderIgId,
      senderUsername,
      senderName,
      contentType: finalContentType,
      contentText: text,
      mediaUrl,
      mediaType,
      sentAt,
      metadata: extraMeta,
    });
  }

  return parsed.sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
}

/**
 * Converte conversas retornadas por `INSTAGRAM_LIST_ALL_CONVERSATIONS`.
 */
export function parseComposioConversations(
  raw: unknown,
  businessAccountId: string | null | undefined,
  businessUsername?: string | null,
): ParsedInstagramConversation[] {
  const rows = extractArray(raw, ['conversations', 'data']);
  const bizId = asString(businessAccountId);
  const bizHandle = cleanHandle(asString(businessUsername))?.toLowerCase();

  const result: ParsedInstagramConversation[] = [];

  for (const item of rows) {
    const rec = asRecord(item);
    if (!rec) continue;

    const externalThreadId =
      asString(rec.id) ?? asString(rec.conversation_id);
    if (!externalThreadId) continue;

    const participants = extractArray(rec.participants, ['data']).map(asRecord);
    const customerParticipant =
      participants.find((p) => {
        if (!p) return false;
        const pid = asString(p.id);
        const phandle = cleanHandle(asString(p.username))?.toLowerCase();
        if (bizId && pid === bizId) return false;
        if (bizHandle && phandle === bizHandle) return false;
        return Boolean(pid || phandle);
      }) ?? participants.find((p) => Boolean(p));

    const embeddedMessages = parseComposioMessages(
      rec.messages,
      bizId,
      bizHandle,
    );

    const firstCustomerMsg = embeddedMessages.find(
      (m) => m.senderType === 'customer' && m.senderIgId,
    );

    const participantIgId =
      asString(customerParticipant?.id) ??
      firstCustomerMsg?.senderIgId ??
      `thread:${externalThreadId}`;

    const participantUsername =
      cleanHandle(asString(customerParticipant?.username)) ??
      firstCustomerMsg?.senderUsername ??
      null;

    const participantName =
      asString(customerParticipant?.name) ??
      firstCustomerMsg?.senderName ??
      (participantUsername ? `@${participantUsername}` : null);

    const participantAvatarUrl =
      asString(customerParticipant?.profile_pic) ??
      asString(customerParticipant?.profile_picture_url) ??
      null;

    const updatedAt =
      safeIsoDate(rec.updated_time) ??
      (embeddedMessages.length > 0
        ? embeddedMessages[embeddedMessages.length - 1].sentAt
        : null);

    result.push({
      externalThreadId,
      participantIgId,
      participantUsername,
      participantName,
      participantAvatarUrl,
      updatedAt,
      messages: embeddedMessages,
    });
  }

  return result;
}

/**
 * Converte lista de mídias/posts recentes do perfil Instagram.
 */
export function parseComposioMediaList(raw: unknown): ParsedInstagramMedia[] {
  const rows = extractArray(raw, ['media', 'data']);
  const result: ParsedInstagramMedia[] = [];

  for (const item of rows) {
    const rec = asRecord(item);
    if (!rec) continue;
    const mediaId = asString(rec.id) ?? asString(rec.media_id);
    if (!mediaId) continue;

    result.push({
      mediaId,
      caption: asString(rec.caption),
      permalink: asString(rec.permalink),
      thumbnailUrl:
        asString(rec.thumbnail_url) ?? asString(rec.media_url) ?? null,
      mediaType: asString(rec.media_type),
      timestamp: safeIsoDate(rec.timestamp),
    });
  }

  return result;
}

/**
 * Converte lista de comentários retornada por `INSTAGRAM_LIST_MEDIA_COMMENTS`.
 */
export function parseComposioComments(
  raw: unknown,
  businessAccountId: string | null | undefined,
  businessUsername?: string | null,
): ParsedInstagramComment[] {
  const rows = extractArray(raw, ['comments', 'data']);
  const bizId = asString(businessAccountId);
  const bizHandle = cleanHandle(asString(businessUsername))?.toLowerCase();

  const result: ParsedInstagramComment[] = [];

  for (const item of rows) {
    const rec = asRecord(item);
    if (!rec) continue;

    const commentId = asString(rec.id) ?? asString(rec.comment_id);
    const text = asString(rec.text);
    if (!commentId || !text) continue;

    const fromRec = asRecord(rec.from);
    const authorIgId = asString(fromRec?.id) ?? asString(rec.user_id);
    const authorUsername = cleanHandle(
      asString(rec.username) ?? asString(fromRec?.username),
    );

    const isFromBusiness =
      (bizId !== null && authorIgId === bizId) ||
      (bizHandle !== undefined &&
        authorUsername !== null &&
        authorUsername.toLowerCase() === bizHandle);

    const commentedAt =
      safeIsoDate(rec.timestamp) ??
      safeIsoDate(rec.created_time) ??
      new Date().toISOString();

    result.push({
      commentId,
      parentCommentId: asString(rec.parent_id),
      authorIgId,
      authorUsername,
      text,
      isFromBusiness,
      commentedAt,
    });
  }

  return result;
}

/**
 * Gera prévia amigável de mensagem para exibir na lista de conversas.
 */
export function instagramMessagePreview(
  contentType: InstagramMessageContentType,
  contentText: string | null | undefined,
): string {
  const clean = contentText?.trim();
  if (clean) return clean;
  switch (contentType) {
    case 'image':
      return '[Imagem]';
    case 'video':
      return '[Vídeo]';
    case 'audio':
      return '[Áudio]';
    case 'story_reply':
      return '[Resposta ao Story]';
    case 'share':
      return '[Publicação compartilhada]';
    default:
      return '[Mensagem]';
  }
}
