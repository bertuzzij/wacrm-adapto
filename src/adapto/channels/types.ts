// ============================================================
// Tipos compartilhados do núcleo Multi-Channel (Composio) e
// do módulo isolado de Instagram (DMs + Comentários).
// ============================================================

export type ExternalChannelType =
  | 'instagram'
  | 'messenger'
  | 'gmail'
  | 'slack'
  | 'telegram'
  | 'other';

export type ChannelProviderType = 'composio' | 'meta_direct' | 'custom';

export type ChannelConnectionStatus =
  | 'pending'
  | 'connected'
  | 'disconnected'
  | 'error';

export interface ChannelConnection {
  id: string;
  account_id: string;
  channel: ExternalChannelType;
  provider: ChannelProviderType;
  status: ChannelConnectionStatus;
  composio_entity_id: string | null;
  composio_connected_account_id: string | null;
  composio_auth_config_id: string | null;
  external_account_id: string | null;
  display_name: string | null;
  username: string | null;
  avatar_url: string | null;
  settings: Record<string, unknown>;
  last_synced_at: string | null;
  last_error: string | null;
  connected_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContactIdentity {
  id: string;
  account_id: string;
  contact_id: string;
  channel: ExternalChannelType;
  external_user_id: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export type InstagramConversationStatus = 'open' | 'pending' | 'closed';

export interface LinkedContactSummary {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  company: string | null;
  avatar_url: string | null;
}

export interface InstagramConversation {
  id: string;
  account_id: string;
  channel_connection_id: string | null;
  external_thread_id: string;
  participant_ig_id: string;
  participant_username: string | null;
  participant_name: string | null;
  participant_avatar_url: string | null;
  contact_id: string | null;
  status: InstagramConversationStatus;
  assigned_agent_id: string | null;
  unread_count: number;
  last_message_text: string | null;
  last_message_at: string | null;
  last_inbound_at: string | null;
  last_reply_at: string | null;
  created_at: string;
  updated_at: string;
  contact?: LinkedContactSummary | null;
}

export type InstagramMessageSender = 'customer' | 'agent';

export type InstagramMessageContentType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'story_reply'
  | 'share'
  | 'unsupported';

export type InstagramMessageStatus =
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

export interface InstagramMessage {
  id: string;
  account_id: string;
  conversation_id: string;
  external_message_id: string | null;
  sender_type: InstagramMessageSender;
  sender_id: string | null;
  sender_name: string | null;
  content_type: InstagramMessageContentType;
  content_text: string | null;
  media_url: string | null;
  media_type: string | null;
  status: InstagramMessageStatus;
  error_message: string | null;
  metadata: Record<string, unknown>;
  sent_at: string;
  created_at: string;
}

export type InstagramCommentStatus =
  | 'pending'
  | 'replied'
  | 'ignored'
  | 'deleted';

export interface InstagramComment {
  id: string;
  account_id: string;
  channel_connection_id: string | null;
  media_id: string;
  media_caption: string | null;
  media_permalink: string | null;
  media_thumbnail_url: string | null;
  media_type: string | null;
  comment_id: string;
  parent_comment_id: string | null;
  author_ig_id: string | null;
  author_username: string | null;
  text: string;
  contact_id: string | null;
  is_from_business: boolean;
  status: InstagramCommentStatus;
  reply_text: string | null;
  reply_comment_id: string | null;
  replied_by: string | null;
  replied_at: string | null;
  commented_at: string;
  created_at: string;
  updated_at: string;
  contact?: LinkedContactSummary | null;
}

export type InstagramWindowStatus =
  | 'open'
  | 'closing_soon'
  | 'expired'
  | 'unknown';

export interface InstagramWindowState {
  status: InstagramWindowStatus;
  canReply: boolean;
  expiresAt: string | null;
  remainingMs: number | null;
}

export interface InstagramConnectionSummary {
  composioConfigured: boolean;
  authConfigConfigured: boolean;
  webhookConfigured: boolean;
  connection: ChannelConnection | null;
}

// ============================================================
// Formatos normalizados retornados pelos parsers do Composio
// ============================================================

export interface ParsedInstagramProfile {
  externalAccountId: string | null;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface ParsedInstagramConversation {
  externalThreadId: string;
  participantIgId: string;
  participantUsername: string | null;
  participantName: string | null;
  participantAvatarUrl: string | null;
  updatedAt: string | null;
  messages: ParsedInstagramMessage[];
}

export interface ParsedInstagramMessage {
  externalMessageId: string;
  senderType: InstagramMessageSender;
  senderIgId: string | null;
  senderUsername: string | null;
  senderName: string | null;
  contentType: InstagramMessageContentType;
  contentText: string | null;
  mediaUrl: string | null;
  mediaType: string | null;
  sentAt: string;
  metadata: Record<string, unknown>;
}

export interface ParsedInstagramMedia {
  mediaId: string;
  caption: string | null;
  permalink: string | null;
  thumbnailUrl: string | null;
  mediaType: string | null;
  timestamp: string | null;
}

export interface ParsedInstagramComment {
  commentId: string;
  parentCommentId: string | null;
  authorIgId: string | null;
  authorUsername: string | null;
  text: string;
  isFromBusiness: boolean;
  commentedAt: string;
}
