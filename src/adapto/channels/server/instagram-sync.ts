// ============================================================
// Motor de sincronização e persistência idempotente do Instagram
// (DMs + Comentários + Vínculo com Contatos do CRM).
//
// Opera EXCLUSIVAMENTE nas tabelas `adapto_channel_connections`,
// `adapto_contact_identities`, `adapto_instagram_conversations`,
// `adapto_instagram_messages` e `adapto_instagram_comments`.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  accountIdFromComposioUserId,
  instagramMessagePreview,
  parseComposioComments,
  parseComposioMessages,
} from '../rules';
import type {
  ChannelConnection,
  InstagramConversation,
  ParsedInstagramMessage,
} from '../types';
import {
  fetchInstagramProfile,
  listInstagramConversations,
  listInstagramMedia,
  listInstagramMediaComments,
  listInstagramMessages,
  type InstagramAdapterContext,
} from './instagram-adapter';

export interface InstagramSyncResult {
  conversationsSynced: number;
  messagesInserted: number;
  commentsSynced: number;
  warnings: string[];
}

export async function getInstagramConnection(
  db: SupabaseClient,
  accountId: string,
): Promise<ChannelConnection | null> {
  const { data, error } = await db
    .from('adapto_channel_connections')
    .select('*')
    .eq('account_id', accountId)
    .eq('channel', 'instagram')
    .eq('provider', 'composio')
    .maybeSingle();

  if (error) {
    console.error('[instagram-sync] falha ao buscar conexão:', error.message);
    return null;
  }
  return (data as ChannelConnection | null) ?? null;
}

export function adapterContextFromConnection(
  connection: ChannelConnection,
): InstagramAdapterContext {
  return {
    accountId: connection.account_id,
    connectedAccountId: connection.composio_connected_account_id,
    businessAccountId: connection.external_account_id,
    businessUsername: connection.username,
  };
}

/**
 * Resolve o `contact_id` caso a identidade do Instagram já esteja vinculada
 * a um contato do CRM em `adapto_contact_identities`.
 */
async function findLinkedContactId(
  db: SupabaseClient,
  accountId: string,
  externalUserId: string,
): Promise<string | null> {
  if (!externalUserId || externalUserId.startsWith('thread:')) return null;
  const { data } = await db
    .from('adapto_contact_identities')
    .select('contact_id')
    .eq('account_id', accountId)
    .eq('channel', 'instagram')
    .eq('external_user_id', externalUserId)
    .maybeSingle();

  return (data?.contact_id as string | undefined) ?? null;
}

/**
 * Garante que o perfil da conta profissional (`external_account_id`, `username`)
 * esteja preenchido antes de sincronizar DMs/comentários (para diferenciar
 * mensagens da empresa vs do cliente).
 */
export async function ensureConnectionProfile(
  db: SupabaseClient,
  connection: ChannelConnection,
): Promise<ChannelConnection> {
  if (connection.external_account_id && connection.username) {
    return connection;
  }

  try {
    const profile = await fetchInstagramProfile(
      adapterContextFromConnection(connection),
    );
    if (
      profile.externalAccountId ||
      profile.username ||
      profile.displayName ||
      profile.avatarUrl
    ) {
      const updates: Record<string, unknown> = {};
      if (profile.externalAccountId) {
        updates.external_account_id = profile.externalAccountId;
      }
      if (profile.username) updates.username = profile.username;
      if (profile.displayName) updates.display_name = profile.displayName;
      if (profile.avatarUrl) updates.avatar_url = profile.avatarUrl;

      const { data } = await db
        .from('adapto_channel_connections')
        .update(updates)
        .eq('id', connection.id)
        .select('*')
        .single();

      if (data) return data as ChannelConnection;
    }
  } catch (err) {
    console.warn(
      '[instagram-sync] não foi possível atualizar perfil da conta:',
      err instanceof Error ? err.message : err,
    );
  }

  return connection;
}

/**
 * Insere mensagens novas (deduplicadas por `external_message_id`) e atualiza
 * os metadados da conversa (`last_message_*`, `last_inbound_at`, `unread_count`).
 */
export async function persistParsedMessages(
  db: SupabaseClient,
  params: {
    accountId: string;
    conversation: InstagramConversation;
    messages: ParsedInstagramMessage[];
    incrementUnreadOnNewInbound: boolean;
  },
): Promise<{ insertedCount: number }> {
  const { accountId, conversation, messages, incrementUnreadOnNewInbound } =
    params;
  if (messages.length === 0) return { insertedCount: 0 };

  const externalIds = messages
    .map((m) => m.externalMessageId)
    .filter((id): id is string => Boolean(id));

  const existingIds = new Set<string>();
  if (externalIds.length > 0) {
    const { data: existingRows } = await db
      .from('adapto_instagram_messages')
      .select('external_message_id')
      .eq('account_id', accountId)
      .in('external_message_id', externalIds);

    for (const row of existingRows ?? []) {
      const id = (row as { external_message_id?: string | null })
        .external_message_id;
      if (id) existingIds.add(id);
    }
  }

  const freshMessages = messages.filter(
    (m) => !existingIds.has(m.externalMessageId),
  );

  let insertedCount = 0;
  if (freshMessages.length > 0) {
    const rows = freshMessages.map((m) => ({
      account_id: accountId,
      conversation_id: conversation.id,
      external_message_id: m.externalMessageId,
      sender_type: m.senderType,
      sender_id: null,
      sender_name:
        m.senderName ??
        (m.senderUsername ? `@${m.senderUsername}` : null),
      content_type: m.contentType,
      content_text: m.contentText,
      media_url: m.mediaUrl,
      media_type: m.mediaType,
      status: m.senderType === 'customer' ? 'delivered' : 'sent',
      metadata: m.metadata,
      sent_at: m.sentAt,
    }));

    const { error: insertErr } = await db
      .from('adapto_instagram_messages')
      .insert(rows);

    if (insertErr) {
      // Corrida rara de sync simultâneo (23505): insere item a item ignorando duplicatas
      if (insertErr.code === '23505') {
        for (const row of rows) {
          const { error: singleErr } = await db
            .from('adapto_instagram_messages')
            .insert(row);
          if (!singleErr) {
            insertedCount++;
          } else if (singleErr.code !== '23505') {
            console.error(
              '[instagram-sync] falha ao inserir mensagem:',
              singleErr.message,
            );
          }
        }
      } else {
        console.error(
          '[instagram-sync] falha ao inserir mensagens:',
          insertErr.message,
        );
        return { insertedCount: 0 };
      }
    } else {
      insertedCount = freshMessages.length;
    }
  }

  // Atualiza resumo da conversa com base nas mensagens mais recentes
  const latest = messages[messages.length - 1];
  const latestInbound = [...messages]
    .reverse()
    .find((m) => m.senderType === 'customer');
  const latestReply = [...messages]
    .reverse()
    .find((m) => m.senderType === 'agent');

  const newInboundCount = incrementUnreadOnNewInbound
    ? freshMessages.filter((m) => m.senderType === 'customer').length
    : 0;

  const updates: Record<string, unknown> = {};
  const existingLastMs = conversation.last_message_at
    ? Date.parse(conversation.last_message_at)
    : 0;
  const candidateLastMs = Date.parse(latest.sentAt);

  if (!existingLastMs || candidateLastMs >= existingLastMs) {
    updates.last_message_text = instagramMessagePreview(
      latest.contentType,
      latest.contentText,
    );
    updates.last_message_at = latest.sentAt;
  }

  if (latestInbound) {
    const prevInboundMs = conversation.last_inbound_at
      ? Date.parse(conversation.last_inbound_at)
      : 0;
    if (!prevInboundMs || Date.parse(latestInbound.sentAt) > prevInboundMs) {
      updates.last_inbound_at = latestInbound.sentAt;
    }
  }

  if (latestReply) {
    const prevReplyMs = conversation.last_reply_at
      ? Date.parse(conversation.last_reply_at)
      : 0;
    if (!prevReplyMs || Date.parse(latestReply.sentAt) > prevReplyMs) {
      updates.last_reply_at = latestReply.sentAt;
    }
  }

  if (newInboundCount > 0) {
    updates.unread_count = (conversation.unread_count ?? 0) + newInboundCount;
    if (conversation.status === 'closed') {
      updates.status = 'open';
    }
  }

  if (Object.keys(updates).length > 0) {
    await db
      .from('adapto_instagram_conversations')
      .update(updates)
      .eq('id', conversation.id);
  }

  return { insertedCount };
}

/**
 * Sincroniza uma conversa específica de DM (puxando histórico mais recente).
 */
export async function syncSingleInstagramConversation(
  db: SupabaseClient,
  connection: ChannelConnection,
  conversationId: string,
): Promise<{ messagesInserted: number }> {
  const { data: conv } = await db
    .from('adapto_instagram_conversations')
    .select('*')
    .eq('id', conversationId)
    .eq('account_id', connection.account_id)
    .maybeSingle();

  if (!conv) return { messagesInserted: 0 };

  const hydratedConn = await ensureConnectionProfile(db, connection);
  const ctx = adapterContextFromConnection(hydratedConn);
  const conversation = conv as InstagramConversation;

  const messages = await listInstagramMessages(
    ctx,
    conversation.external_thread_id,
    { limit: 50 },
  );

  const { insertedCount } = await persistParsedMessages(db, {
    accountId: connection.account_id,
    conversation,
    messages,
    incrementUnreadOnNewInbound: false,
  });

  return { messagesInserted: insertedCount };
}

/**
 * Sincronização incremental da conta Instagram (DMs e/ou Comentários).
 */
export async function syncInstagramAccount(
  db: SupabaseClient,
  rawConnection: ChannelConnection,
  opts: { scope?: 'dms' | 'comments' | 'all'; forceFullMessages?: boolean } = {},
): Promise<InstagramSyncResult> {
  const scope = opts.scope ?? 'all';
  const forceFullMessages = opts.forceFullMessages === true;
  const warnings: string[] = [];
  let conversationsSynced = 0;
  let messagesInserted = 0;
  let commentsSynced = 0;

  const connection = await ensureConnectionProfile(db, rawConnection);
  const ctx = adapterContextFromConnection(connection);
  const isInitialSync = !connection.last_synced_at;

  // 1) Direct Messages
  if (scope === 'dms' || scope === 'all') {
    try {
      const parsedConvs = await listInstagramConversations(ctx, { limit: 25 });

      for (const parsed of parsedConvs) {
        const linkedContactId = await findLinkedContactId(
          db,
          connection.account_id,
          parsed.participantIgId,
        );

        const { data: existingConv } = await db
          .from('adapto_instagram_conversations')
          .select('*')
          .eq('account_id', connection.account_id)
          .eq('external_thread_id', parsed.externalThreadId)
          .maybeSingle();

        const isNewConversation = !existingConv;
        let conversationRow: InstagramConversation | null =
          (existingConv as InstagramConversation | null) ?? null;

        if (!conversationRow) {
          const { data: created, error: createErr } = await db
            .from('adapto_instagram_conversations')
            .insert({
              account_id: connection.account_id,
              channel_connection_id: connection.id,
              external_thread_id: parsed.externalThreadId,
              participant_ig_id: parsed.participantIgId,
              participant_username: parsed.participantUsername,
              participant_name: parsed.participantName,
              participant_avatar_url: parsed.participantAvatarUrl,
              contact_id: linkedContactId,
              last_message_at: parsed.updatedAt,
            })
            .select('*')
            .single();

          if (createErr) {
            warnings.push(
              `Falha ao salvar conversa ${parsed.externalThreadId}: ${createErr.message}`,
            );
            continue;
          }
          conversationRow = created as InstagramConversation;
        } else {
          const metaUpdates: Record<string, unknown> = {};
          if (
            parsed.participantUsername &&
            parsed.participantUsername !== conversationRow.participant_username
          ) {
            metaUpdates.participant_username = parsed.participantUsername;
          }
          if (
            parsed.participantName &&
            parsed.participantName !== conversationRow.participant_name
          ) {
            metaUpdates.participant_name = parsed.participantName;
          }
          if (
            parsed.participantAvatarUrl &&
            parsed.participantAvatarUrl !==
              conversationRow.participant_avatar_url
          ) {
            metaUpdates.participant_avatar_url = parsed.participantAvatarUrl;
          }
          if (linkedContactId && !conversationRow.contact_id) {
            metaUpdates.contact_id = linkedContactId;
          }
          if (Object.keys(metaUpdates).length > 0) {
            const { data: updated } = await db
              .from('adapto_instagram_conversations')
              .update(metaUpdates)
              .eq('id', conversationRow.id)
              .select('*')
              .single();
            if (updated) conversationRow = updated as InstagramConversation;
          }
        }

        conversationsSynced++;

        // Delta inteligente: só busca mensagens se a conversa é nova, está sem
        // histórico salvo, teve `updated_time` mais recente ou foi forçada.
        const remoteUpdatedMs = parsed.updatedAt
          ? Date.parse(parsed.updatedAt)
          : 0;
        const localLastMs = conversationRow.last_message_at
          ? Date.parse(conversationRow.last_message_at)
          : 0;
        const hasNewActivity =
          isNewConversation ||
          forceFullMessages ||
          !conversationRow.last_message_text ||
          (remoteUpdatedMs > 0 && remoteUpdatedMs > localLastMs + 1_000);

        let msgs = parsed.messages;
        if (msgs.length === 0 && hasNewActivity) {
          try {
            msgs = await listInstagramMessages(ctx, parsed.externalThreadId, {
              limit: 25,
            });
          } catch (msgErr) {
            warnings.push(
              `Não foi possível carregar mensagens da conversa ${parsed.externalThreadId}: ${
                msgErr instanceof Error ? msgErr.message : String(msgErr)
              }`,
            );
          }
        }

        if (msgs.length > 0 && conversationRow) {
          const { insertedCount } = await persistParsedMessages(db, {
            accountId: connection.account_id,
            conversation: conversationRow,
            messages: msgs,
            incrementUnreadOnNewInbound: !isInitialSync,
          });
          messagesInserted += insertedCount;
        }
      }
    } catch (err) {
      warnings.push(
        `Sincronização de DMs falhou: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2) Comentários em Posts e Reels
  if (scope === 'comments' || scope === 'all') {
    try {
      const mediaList = await listInstagramMedia(ctx, { limit: 10 });

      for (const media of mediaList) {
        try {
          const comments = await listInstagramMediaComments(ctx, media.mediaId);
          for (const comment of comments) {
            if (comment.isFromBusiness) continue;

            const linkedContactId = comment.authorIgId
              ? await findLinkedContactId(
                  db,
                  connection.account_id,
                  comment.authorIgId,
                )
              : null;

            const { data: existingComment } = await db
              .from('adapto_instagram_comments')
              .select('id, status, contact_id')
              .eq('account_id', connection.account_id)
              .eq('comment_id', comment.commentId)
              .maybeSingle();

            if (!existingComment) {
              const { error: insertErr } = await db
                .from('adapto_instagram_comments')
                .insert({
                  account_id: connection.account_id,
                  channel_connection_id: connection.id,
                  media_id: media.mediaId,
                  media_caption: media.caption,
                  media_permalink: media.permalink,
                  media_thumbnail_url: media.thumbnailUrl,
                  media_type: media.mediaType,
                  comment_id: comment.commentId,
                  parent_comment_id: comment.parentCommentId,
                  author_ig_id: comment.authorIgId,
                  author_username: comment.authorUsername,
                  text: comment.text,
                  contact_id: linkedContactId,
                  is_from_business: false,
                  status: 'pending',
                  commented_at: comment.commentedAt,
                });

              if (!insertErr) {
                commentsSynced++;
              }
            } else if (linkedContactId && !existingComment.contact_id) {
              await db
                .from('adapto_instagram_comments')
                .update({ contact_id: linkedContactId })
                .eq('id', existingComment.id);
            }
          }
        } catch (mediaErr) {
          warnings.push(
            `Comentários da mídia ${media.mediaId}: ${
              mediaErr instanceof Error ? mediaErr.message : String(mediaErr)
            }`,
          );
        }
      }
    } catch (err) {
      warnings.push(
        `Sincronização de comentários falhou: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  await db
    .from('adapto_channel_connections')
    .update({
      last_synced_at: new Date().toISOString(),
      last_error: warnings.length > 0 ? warnings[0].slice(0, 500) : null,
    })
    .eq('id', connection.id);

  return {
    conversationsSynced,
    messagesInserted,
    commentsSynced,
    warnings,
  };
}

/**
 * Processa eventos push entregues pelo webhook do Composio (plug-and-play
 * para quando triggers push estiverem ativos no workspace).
 */
export async function processComposioInstagramWebhook(
  db: SupabaseClient,
  payload: Record<string, unknown>,
): Promise<{ handled: boolean; reason?: string }> {
  const metadata =
    payload.metadata && typeof payload.metadata === 'object'
      ? (payload.metadata as Record<string, unknown>)
      : {};
  const data =
    payload.data && typeof payload.data === 'object'
      ? (payload.data as Record<string, unknown>)
      : payload;

  const connectedAccountId =
    typeof metadata.connected_account_id === 'string'
      ? metadata.connected_account_id
      : typeof payload.connected_account_id === 'string'
        ? payload.connected_account_id
        : null;

  const composioUserId =
    typeof metadata.user_id === 'string'
      ? metadata.user_id
      : typeof payload.user_id === 'string'
        ? payload.user_id
        : null;

  let connection: ChannelConnection | null = null;
  if (connectedAccountId) {
    const { data: row } = await db
      .from('adapto_channel_connections')
      .select('*')
      .eq('composio_connected_account_id', connectedAccountId)
      .eq('channel', 'instagram')
      .maybeSingle();
    connection = (row as ChannelConnection | null) ?? null;
  }

  if (!connection && composioUserId) {
    const accountId = accountIdFromComposioUserId(composioUserId);
    if (accountId) {
      connection = await getInstagramConnection(db, accountId);
    }
  }

  if (!connection) {
    return { handled: false, reason: 'connection_not_found' };
  }

  const triggerSlug = String(
    metadata.trigger_slug ?? payload.type ?? '',
  ).toUpperCase();

  // Comentário recebido
  if (triggerSlug.includes('COMMENT')) {
    const parsed = parseComposioComments(
      { data: [data] },
      connection.external_account_id,
      connection.username,
    );
    const mediaId =
      typeof data.media_id === 'string'
        ? data.media_id
        : typeof (data.media as Record<string, unknown> | undefined)?.id ===
            'string'
          ? String((data.media as Record<string, unknown>).id)
          : 'unknown';

    for (const comment of parsed) {
      if (comment.isFromBusiness) continue;
      await db.from('adapto_instagram_comments').upsert(
        {
          account_id: connection.account_id,
          channel_connection_id: connection.id,
          media_id: mediaId,
          comment_id: comment.commentId,
          parent_comment_id: comment.parentCommentId,
          author_ig_id: comment.authorIgId,
          author_username: comment.authorUsername,
          text: comment.text,
          is_from_business: false,
          status: 'pending',
          commented_at: comment.commentedAt,
        },
        { onConflict: 'account_id,comment_id', ignoreDuplicates: true },
      );
    }
    return { handled: true };
  }

  // DM recebida
  const parsedMsgs = parseComposioMessages(
    { data: [data] },
    connection.external_account_id,
    connection.username,
  );
  if (parsedMsgs.length === 0) {
    // Fallback: dispara sync incremental de DMs
    await syncInstagramAccount(db, connection, { scope: 'dms' });
    return { handled: true };
  }

  const msg = parsedMsgs[0];
  const externalThreadId =
    typeof data.conversation_id === 'string' && data.conversation_id.trim()
      ? data.conversation_id.trim()
      : msg.senderIgId
        ? `ig:${msg.senderIgId}`
        : `ig:${msg.externalMessageId}`;

  const participantIgId = msg.senderIgId ?? `thread:${externalThreadId}`;

  const { data: existingConv } = await db
    .from('adapto_instagram_conversations')
    .select('*')
    .eq('account_id', connection.account_id)
    .eq('external_thread_id', externalThreadId)
    .maybeSingle();

  let conversation = (existingConv as InstagramConversation | null) ?? null;
  if (!conversation) {
    const linkedContactId = await findLinkedContactId(
      db,
      connection.account_id,
      participantIgId,
    );
    const { data: created } = await db
      .from('adapto_instagram_conversations')
      .insert({
        account_id: connection.account_id,
        channel_connection_id: connection.id,
        external_thread_id: externalThreadId,
        participant_ig_id: participantIgId,
        participant_username: msg.senderUsername,
        participant_name: msg.senderName,
        contact_id: linkedContactId,
        last_message_text: instagramMessagePreview(
          msg.contentType,
          msg.contentText,
        ),
        last_message_at: msg.sentAt,
        last_inbound_at: msg.senderType === 'customer' ? msg.sentAt : null,
      })
      .select('*')
      .single();
    conversation = (created as InstagramConversation | null) ?? null;
  }

  if (conversation) {
    await persistParsedMessages(db, {
      accountId: connection.account_id,
      conversation,
      messages: [msg],
      incrementUnreadOnNewInbound: true,
    });
  }

  return { handled: true };
}
