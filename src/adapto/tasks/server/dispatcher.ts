import type { SupabaseClient } from "@supabase/supabase-js";
import {
  sendPushToAccount,
  type PushPayload,
  type PushResult,
} from "@/adapto/push/sender";
import { DEFAULT_TIMEZONE } from "@/adapto/agenda/rules";
import type { Task } from "../types";

export interface TaskDispatcherDeps {
  sendPush?: (accountId: string, payload: PushPayload) => Promise<PushResult>;
}

async function resolveAccountMemberUserIds(
  db: SupabaseClient,
  accountId: string,
): Promise<string[]> {
  const { data, error } = await db
    .from("profiles")
    .select("user_id")
    .eq("account_id", accountId);

  if (error || !data) return [];
  return (data as Array<{ user_id: string | null }>)
    .map((r) => r.user_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

/**
 * Processa lembretes vencidos de tarefas em aberto (`reminder_at <= now`
 * e `reminder_sent_at IS NULL`), usando claim atômico no Postgres para
 * evitar duplicação entre múltiplas réplicas/crons.
 */
export async function processDueTaskReminders(
  db: SupabaseClient,
  now = new Date(),
  deps: TaskDispatcherDeps = {},
): Promise<{ taskRemindersSent: number }> {
  const sendPush = deps.sendPush ?? sendPushToAccount;
  const nowIso = now.toISOString();

  const { data: dueTasks, error } = await db
    .from("adapto_tasks")
    .select(
      "id, account_id, title, due_at, assigned_to, contact_id, conversation_id, contact:contacts!adapto_tasks_contact_id_fkey(id, name, phone)",
    )
    .in("status", ["pending", "in_progress"])
    .is("reminder_sent_at", null)
    .not("reminder_at", "is", null)
    .lte("reminder_at", nowIso)
    .order("reminder_at", { ascending: true })
    .limit(50);

  if (error || !dueTasks || dueTasks.length === 0) {
    return { taskRemindersSent: 0 };
  }

  let taskRemindersSent = 0;

  type DueTaskRow = Pick<
    Task,
    | "id"
    | "account_id"
    | "title"
    | "due_at"
    | "assigned_to"
    | "contact_id"
    | "conversation_id"
  > & {
    contact?:
      | { id: string; name: string | null; phone: string | null }
      | Array<{ id: string; name: string | null; phone: string | null }>
      | null;
  };

  for (const row of dueTasks as unknown as DueTaskRow[]) {
    // Claim atômico via `reminder_sent_at IS NULL`
    const { data: claimed } = await db
      .from("adapto_tasks")
      .update({ reminder_sent_at: nowIso })
      .eq("id", row.id)
      .in("status", ["pending", "in_progress"])
      .is("reminder_sent_at", null)
      .select("id")
      .maybeSingle();

    if (!claimed) continue;

    const recipients = row.assigned_to
      ? [row.assigned_to]
      : await resolveAccountMemberUserIds(db, row.account_id);

    const dueFormatted = row.due_at
      ? new Intl.DateTimeFormat("pt-BR", {
          timeZone: DEFAULT_TIMEZONE,
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(new Date(row.due_at))
      : "Prazo atingido";

    const contactObj = Array.isArray(row.contact)
      ? row.contact[0]
      : row.contact;
    const contactSuffix = contactObj?.name
      ? ` · ${contactObj.name}`
      : contactObj?.phone
        ? ` · ${contactObj.phone}`
        : "";

    const title = `Tarefa: ${row.title}`;
    const body = `${dueFormatted}${contactSuffix}`;

    if (recipients.length > 0) {
      const uniqueRecipients = Array.from(new Set(recipients));
      const rows = uniqueRecipients.map((userId) => ({
        account_id: row.account_id,
        user_id: userId,
        type: "task_reminder" as const,
        conversation_id: row.conversation_id ?? null,
        contact_id: row.contact_id ?? null,
        actor_user_id: null,
        title,
        body,
      }));
      const { error: notifErr } = await db.from("notifications").insert(rows);
      if (notifErr) {
        console.error(
          "[tasks] falha ao inserir notificação de lembrete:",
          notifErr.message,
        );
      }
    }

    await sendPush(row.account_id, {
      title,
      body,
      url: `/tasks?task=${row.id}`,
    }).catch(() => undefined);

    taskRemindersSent += 1;
  }

  return { taskRemindersSent };
}

/**
 * Notifica um membro da equipe quando uma tarefa é atribuída a ele por
 * outra pessoa (notificação in-app + Push OneSignal).
 */
export async function notifyTaskAssigned(
  db: SupabaseClient,
  params: {
    accountId: string;
    taskId: string;
    taskTitle: string;
    assigneeUserId: string | null;
    actorUserId: string;
    conversationId?: string | null;
    contactId?: string | null;
  },
  deps: TaskDispatcherDeps = {},
): Promise<void> {
  if (!params.assigneeUserId || params.assigneeUserId === params.actorUserId) {
    return;
  }

  const sendPush = deps.sendPush ?? sendPushToAccount;
  const title = `Nova tarefa atribuída: ${params.taskTitle}`;
  const body = "Toque para abrir a tarefa.";

  const { error } = await db.from("notifications").insert({
    account_id: params.accountId,
    user_id: params.assigneeUserId,
    type: "task_assigned",
    conversation_id: params.conversationId ?? null,
    contact_id: params.contactId ?? null,
    actor_user_id: params.actorUserId,
    title,
    body,
  });

  if (error) {
    console.error("[tasks] falha ao notificar atribuição:", error.message);
  }

  await sendPush(params.accountId, {
    title,
    body,
    url: `/tasks?task=${params.taskId}`,
  }).catch(() => undefined);
}
