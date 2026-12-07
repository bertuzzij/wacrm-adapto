import type { Task } from "@/adapto/tasks/types";

export const AGENDA_EVENT_TYPES = [
  "meeting",
  "call",
  "follow_up",
  "visit",
  "task",
  "other",
] as const;
export type AgendaEventType = (typeof AGENDA_EVENT_TYPES)[number];

export const AGENDA_EVENT_STATUSES = [
  "scheduled",
  "completed",
  "cancelled",
] as const;
export type AgendaEventStatus = (typeof AGENDA_EVENT_STATUSES)[number];

export const WHATSAPP_REMINDER_STATUSES = [
  "none",
  "pending",
  "sending",
  "sent",
  "failed",
  "cancelled",
] as const;
export type WhatsAppReminderStatus = (typeof WHATSAPP_REMINDER_STATUSES)[number];

export const SCHEDULED_ATTACHMENT_KINDS = [
  "image",
  "video",
  "document",
  "audio",
] as const;
export type ScheduledAttachmentKind =
  (typeof SCHEDULED_ATTACHMENT_KINDS)[number];

export interface ScheduledMessageAttachment {
  kind: ScheduledAttachmentKind;
  media_url: string;
  media_path?: string | null;
  filename?: string | null;
}

export const SCHEDULED_MESSAGE_TYPES = [
  "text",
  ...SCHEDULED_ATTACHMENT_KINDS,
] as const;
export type ScheduledMessageType = (typeof SCHEDULED_MESSAGE_TYPES)[number];

export const SCHEDULED_MESSAGE_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
  "cancelled",
] as const;
export type ScheduledMessageStatus = (typeof SCHEDULED_MESSAGE_STATUSES)[number];

export const SCHEDULED_MESSAGE_RECURRENCES = [
  "none",
  "daily",
  "weekly",
  "monthly",
] as const;
export type ScheduledMessageRecurrence =
  (typeof SCHEDULED_MESSAGE_RECURRENCES)[number];

export type ScheduledMessageCancelReason =
  | "user_cancelled"
  | "contact_replied"
  | "conversation_deleted";

export interface AgendaContactSummary {
  id: string;
  name: string | null;
  phone: string | null;
  wa_username?: string | null;
  avatar_url?: string | null;
}

export interface AgendaDealSummary {
  id: string;
  title: string;
  value?: number | null;
  status?: string | null;
}

export interface AgendaMemberSummary {
  user_id: string;
  full_name: string | null;
  email: string | null;
  avatar_url?: string | null;
}

export interface AgendaEvent {
  id: string;
  account_id: string;
  created_by: string | null;
  assigned_to: string | null;
  contact_id: string | null;
  conversation_id: string | null;
  deal_id: string | null;
  title: string;
  description: string | null;
  event_type: AgendaEventType;
  status: AgendaEventStatus;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  color: string | null;
  reminder_minutes_before: number | null;
  reminder_at: string | null;
  reminder_sent_at: string | null;
  whatsapp_reminder_enabled: boolean;
  whatsapp_reminder_minutes_before: number | null;
  whatsapp_reminder_message: string | null;
  whatsapp_reminder_at: string | null;
  whatsapp_reminder_status: WhatsAppReminderStatus;
  whatsapp_reminder_sent_at: string | null;
  whatsapp_reminder_error: string | null;
  whatsapp_reminder_message_id: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  contact?: AgendaContactSummary | null;
  deal?: AgendaDealSummary | null;
  assignee?: AgendaMemberSummary | null;
}

export interface ScheduledMessage {
  id: string;
  account_id: string;
  created_by: string | null;
  contact_id: string;
  conversation_id: string | null;
  deal_id: string | null;
  message_type: ScheduledMessageType;
  content_text: string | null;
  media_url: string | null;
  media_path: string | null;
  filename: string | null;
  attachments?: ScheduledMessageAttachment[] | null;
  scheduled_for: string;
  timezone: string;
  recurrence: ScheduledMessageRecurrence;
  recurrence_interval: number;
  recurrence_until: string | null;
  recurrence_parent_id: string | null;
  cancel_on_reply: boolean;
  status: ScheduledMessageStatus;
  cancel_reason: ScheduledMessageCancelReason | null;
  error_message: string | null;
  sent_at: string | null;
  sent_message_id: string | null;
  attempts: number;
  locked_at: string | null;
  created_at: string;
  updated_at: string;
  contact?: AgendaContactSummary | null;
  deal?: AgendaDealSummary | null;
  creator?: AgendaMemberSummary | null;
}

export type AgendaCalendarView = "month" | "week" | "day" | "list";

export type AgendaFeedItem =
  | {
      kind: "event";
      id: string;
      timestamp: string;
      event: AgendaEvent;
    }
  | {
      kind: "message";
      id: string;
      timestamp: string;
      message: ScheduledMessage;
    }
  | {
      kind: "task";
      id: string;
      timestamp: string;
      task: Task;
    };

export interface CreateAgendaEventInput {
  title: string;
  description?: string | null;
  event_type?: AgendaEventType;
  starts_at: string;
  ends_at?: string | null;
  all_day?: boolean;
  color?: string | null;
  assigned_to?: string | null;
  contact_id?: string | null;
  conversation_id?: string | null;
  deal_id?: string | null;
  reminder_minutes_before?: number | null;
  whatsapp_reminder_enabled?: boolean;
  whatsapp_reminder_minutes_before?: number | null;
  whatsapp_reminder_message?: string | null;
}

export interface CreateScheduledMessageInput {
  contact_id?: string | null;
  conversation_id?: string | null;
  deal_id?: string | null;
  message_type?: ScheduledMessageType;
  content_text?: string | null;
  media_url?: string | null;
  media_path?: string | null;
  filename?: string | null;
  attachments?: ScheduledMessageAttachment[] | null;
  scheduled_for: string;
  timezone?: string | null;
  recurrence?: ScheduledMessageRecurrence;
  recurrence_interval?: number;
  recurrence_until?: string | null;
  cancel_on_reply?: boolean;
}
