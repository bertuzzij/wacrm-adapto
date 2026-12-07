import type {
  AgendaContactSummary,
  AgendaDealSummary,
  AgendaEventStatus,
  AgendaEventType,
  AgendaMemberSummary,
  ScheduledMessageAttachment,
  ScheduledMessageStatus,
  ScheduledMessageType,
} from "@/adapto/agenda/types";

export const TASK_TYPES = [
  "reminder",
  "forward",
  "follow_up",
  "appointment",
  "scheduled_action",
  "other",
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export type TaskBucket = "today" | "scheduled" | "no_date" | "completed";

export type TaskCategoryCardId =
  | "reminder"
  | "forward"
  | "follow_up"
  | "scheduled_action";

export interface TaskChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TaskScheduledMessageSummary {
  id: string;
  contact_id: string;
  conversation_id: string | null;
  message_type: ScheduledMessageType;
  content_text: string | null;
  filename: string | null;
  attachments?: ScheduledMessageAttachment[] | null;
  scheduled_for: string;
  status: ScheduledMessageStatus;
}

export interface TaskAgendaEventSummary {
  id: string;
  title: string;
  event_type: AgendaEventType;
  status: AgendaEventStatus;
  starts_at: string;
}

export interface Task {
  id: string;
  account_id: string;
  created_by: string | null;
  assigned_to: string | null;
  title: string;
  description: string | null;
  task_type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  due_at: string | null;
  reminder_minutes_before: number | null;
  reminder_at: string | null;
  reminder_sent_at: string | null;
  contact_id: string | null;
  conversation_id: string | null;
  source_message_id: string | null;
  source_message_preview: string | null;
  target_contact_id: string | null;
  target_conversation_id: string | null;
  scheduled_message_id: string | null;
  agenda_event_id: string | null;
  deal_id: string | null;
  checklist: TaskChecklistItem[];
  completed_at: string | null;
  completed_by: string | null;
  created_at: string;
  updated_at: string;
  contact?: AgendaContactSummary | null;
  target_contact?: AgendaContactSummary | null;
  scheduled_message?: TaskScheduledMessageSummary | null;
  agenda_event?: TaskAgendaEventSummary | null;
  deal?: AgendaDealSummary | null;
  assignee?: AgendaMemberSummary | null;
}

export interface TaskSummaryCounts {
  todayCount: number;
  overdueCount: number;
  openCount: number;
}

export interface CreateTaskInput {
  title: string;
  description?: string | null;
  task_type?: TaskType;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_at?: string | null;
  reminder_minutes_before?: number | null;
  assigned_to?: string | null;
  contact_id?: string | null;
  conversation_id?: string | null;
  source_message_id?: string | null;
  source_message_preview?: string | null;
  target_contact_id?: string | null;
  target_conversation_id?: string | null;
  scheduled_message_id?: string | null;
  agenda_event_id?: string | null;
  deal_id?: string | null;
  checklist?: TaskChecklistItem[] | null;
}

export type UpdateTaskInput = Partial<CreateTaskInput>;
