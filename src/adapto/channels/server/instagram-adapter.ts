// ============================================================
// Adaptador semântico para o toolkit `instagram` no Composio.
//
// Slugs e parâmetros validados diretamente contra o schema live
// do toolkit `instagram` no Composio (@composio/core v0.33).
// ============================================================

import {
  parseComposioComments,
  parseComposioConversations,
  parseComposioMediaList,
  parseComposioMessages,
  parseComposioProfile,
} from '../rules';
import type {
  ParsedInstagramComment,
  ParsedInstagramConversation,
  ParsedInstagramMedia,
  ParsedInstagramMessage,
  ParsedInstagramProfile,
} from '../types';
import {
  ComposioExecutionError,
  executeInstagramTool,
  proxyInstagramGraphPost,
} from './composio';

export interface InstagramAdapterContext {
  accountId: string;
  connectedAccountId?: string | null;
  businessAccountId?: string | null;
  businessUsername?: string | null;
}

/**
 * Busca dados básicos da conta profissional conectada (`@username`, `id`, foto).
 * Tool: `INSTAGRAM_GET_USER_INFO` (props: fields, ig_user_id, graph_api_version)
 */
export async function fetchInstagramProfile(
  ctx: InstagramAdapterContext,
): Promise<ParsedInstagramProfile> {
  const args: Record<string, unknown> = {
    fields: 'id,user_id,username,name,profile_picture_url',
  };
  if (ctx.businessAccountId) args.ig_user_id = ctx.businessAccountId;

  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_GET_USER_INFO',
    arguments: args,
  });
  return parseComposioProfile(raw);
}

/**
 * Lista conversas de DM recentes da conta conectada.
 * Tool: `INSTAGRAM_LIST_ALL_CONVERSATIONS` (props: after, limit, fields, user_id, platform, ig_user_id)
 */
export async function listInstagramConversations(
  ctx: InstagramAdapterContext,
  opts: { limit?: number; after?: string } = {},
): Promise<ParsedInstagramConversation[]> {
  const args: Record<string, unknown> = {
    limit: opts.limit ?? 25,
    fields: 'id,updated_time,participants',
  };
  if (opts.after) args.after = opts.after;
  if (ctx.businessAccountId) args.ig_user_id = ctx.businessAccountId;

  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_LIST_ALL_CONVERSATIONS',
    arguments: args,
  });

  return parseComposioConversations(
    raw,
    ctx.businessAccountId,
    ctx.businessUsername,
  );
}

/**
 * Lista mensagens de uma conversa específica de DM.
 * Tool: `INSTAGRAM_LIST_ALL_MESSAGES` (req: conversation_id; props: after, limit, fields, conversation_id)
 */
export async function listInstagramMessages(
  ctx: InstagramAdapterContext,
  externalThreadId: string,
  opts: { limit?: number } = {},
): Promise<ParsedInstagramMessage[]> {
  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_LIST_ALL_MESSAGES',
    arguments: {
      conversation_id: externalThreadId,
      limit: opts.limit ?? 50,
      fields: 'id,message,from,to,created_time,attachments,shares,story',
    },
  });

  return parseComposioMessages(
    raw,
    ctx.businessAccountId,
    ctx.businessUsername,
  );
}

/**
 * Envia uma DM de texto para o participante (`recipient_id` = IGSID).
 * Tool: `INSTAGRAM_SEND_TEXT_MESSAGE` (req: recipient_id, text; props: text, ig_user_id, recipient_id, reply_to_message_id)
 */
export async function sendInstagramTextDm(
  ctx: InstagramAdapterContext,
  params: { recipientId: string; text: string },
): Promise<{ externalMessageId: string | null; raw: unknown }> {
  const args: Record<string, unknown> = {
    recipient_id: params.recipientId,
    text: params.text,
  };
  if (ctx.businessAccountId) {
    args.ig_user_id = ctx.businessAccountId;
  }

  const raw = await executeInstagramTool<Record<string, unknown>>({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_SEND_TEXT_MESSAGE',
    arguments: args,
  });

  const externalMessageId = extractMessageId(raw);
  return { externalMessageId, raw };
}

/**
 * Envia uma DM de imagem (URL pública acessível pela Meta) para o participante.
 * Tool: `INSTAGRAM_SEND_IMAGE` (req: recipient_id, image_url; props: image_url, ig_user_id, recipient_id)
 */
export async function sendInstagramImageDm(
  ctx: InstagramAdapterContext,
  params: { recipientId: string; imageUrl: string },
): Promise<{ externalMessageId: string | null; raw: unknown }> {
  const args: Record<string, unknown> = {
    recipient_id: params.recipientId,
    image_url: params.imageUrl,
  };
  if (ctx.businessAccountId) {
    args.ig_user_id = ctx.businessAccountId;
  }

  const raw = await executeInstagramTool<Record<string, unknown>>({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_SEND_IMAGE',
    arguments: args,
  });

  const externalMessageId = extractMessageId(raw);
  return { externalMessageId, raw };
}

/**
 * Envia uma DM de áudio (URL pública `.m4a`/`.mp4`/`.wav` acessível pela Meta)
 * usando `composio.tools.proxyExecute` direto no endpoint oficial de mensagens
 * da Instagram Graph API (`attachment.type = "audio"`).
 */
export async function sendInstagramAudioDm(
  ctx: InstagramAdapterContext,
  params: { recipientId: string; audioUrl: string },
): Promise<{ externalMessageId: string | null; raw: unknown }> {
  if (!ctx.connectedAccountId) {
    throw new ComposioExecutionError(
      'Conexão ativa do Composio não encontrada para envio de áudio.',
      400,
    );
  }

  const endpoint = ctx.businessAccountId
    ? `https://graph.instagram.com/v21.0/${ctx.businessAccountId}/messages`
    : 'https://graph.instagram.com/v21.0/me/messages';

  const raw = await proxyInstagramGraphPost<Record<string, unknown>>({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    endpoint,
    errorCode: 'INSTAGRAM_SEND_AUDIO',
    body: {
      recipient: { id: params.recipientId },
      message: {
        attachment: {
          type: 'audio',
          payload: {
            url: params.audioUrl,
          },
        },
      },
    },
  });

  const externalMessageId = extractMessageId(raw);
  return { externalMessageId, raw };
}

/**
 * Marca a conversa como vista no Instagram (best-effort).
 * Tool: `INSTAGRAM_MARK_SEEN` (req: recipient_id; props: ig_user_id, recipient_id)
 */
export async function markInstagramDmSeen(
  ctx: InstagramAdapterContext,
  recipientId: string,
): Promise<void> {
  const args: Record<string, unknown> = {
    recipient_id: recipientId,
  };
  if (ctx.businessAccountId) {
    args.ig_user_id = ctx.businessAccountId;
  }

  await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_MARK_SEEN',
    arguments: args,
    silentErrorLog: true,
  });
}

/**
 * Lista mídias/posts recentes do perfil para buscar comentários.
 * Tool: `INSTAGRAM_GET_USER_MEDIA` (props: after, limit, ig_user_id)
 */
export async function listInstagramMedia(
  ctx: InstagramAdapterContext,
  opts: { limit?: number } = {},
): Promise<ParsedInstagramMedia[]> {
  const args: Record<string, unknown> = {
    limit: opts.limit ?? 10,
  };
  if (ctx.businessAccountId) {
    args.ig_user_id = ctx.businessAccountId;
  }

  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_GET_USER_MEDIA',
    arguments: args,
  });

  return parseComposioMediaList(raw);
}

/**
 * Lista comentários de uma mídia/post específico.
 * Tool: `INSTAGRAM_GET_IG_MEDIA_COMMENTS` (req: ig_media_id; props: after, limit, before, fields, ig_media_id)
 */
export async function listInstagramMediaComments(
  ctx: InstagramAdapterContext,
  mediaId: string,
): Promise<ParsedInstagramComment[]> {
  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_GET_IG_MEDIA_COMMENTS',
    arguments: {
      ig_media_id: mediaId,
      limit: 50,
      fields: 'id,text,username,from,timestamp,parent_id',
    },
  });

  return parseComposioComments(
    raw,
    ctx.businessAccountId,
    ctx.businessUsername,
  );
}

/**
 * Responde publicamente a um comentário no Instagram.
 * Tool: `INSTAGRAM_POST_IG_COMMENT_REPLIES` (req: ig_comment_id, message)
 */
export async function replyInstagramComment(
  ctx: InstagramAdapterContext,
  params: { commentId: string; message: string },
): Promise<{ replyCommentId: string | null; raw: unknown }> {
  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_POST_IG_COMMENT_REPLIES',
    arguments: {
      ig_comment_id: params.commentId,
      message: params.message,
    },
  });

  const replyCommentId = extractMessageId(raw);
  return { replyCommentId, raw };
}

/**
 * Exclui um comentário (ou uma resposta publicada) no Instagram.
 * Tool: `INSTAGRAM_DELETE_COMMENT` (req: ig_comment_id)
 */
export async function deleteInstagramComment(
  ctx: InstagramAdapterContext,
  commentId: string,
): Promise<{ raw: unknown }> {
  const raw = await executeInstagramTool({
    accountId: ctx.accountId,
    connectedAccountId: ctx.connectedAccountId,
    toolSlug: 'INSTAGRAM_DELETE_COMMENT',
    arguments: {
      ig_comment_id: commentId,
    },
  });

  return { raw };
}

function extractMessageId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  for (const key of ['message_id', 'id', 'comment_id']) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  if (rec.data && typeof rec.data === 'object') {
    return extractMessageId(rec.data);
  }
  return null;
}
