import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  sendMessageToConversation,
  type SendMessageParams,
  type SendMessageResult,
} from "@/lib/whatsapp/send-message";
import { isUniqueViolation } from "@/lib/contacts/dedupe";
import { sendPushToAccount, type PushPayload, type PushResult } from "@/adapto/push/sender";
import { processDueTaskReminders } from "@/adapto/tasks/server/dispatcher";
import {
  computeNextRecurrence,
  DEFAULT_TIMEZONE,
  normalizeScheduledAttachments,
  planScheduledDeliverySteps,
  renderReminderTemplate,
} from "../rules";
import type { AgendaEvent, ScheduledMessage } from "../types";

export interface DispatcherDeps {
  sendMessage?: (
    db: SupabaseClient,
    accountId: string,
    params: SendMessageParams,
  ) => Promise<SendMessageResult>;
  sendPush?: (accountId: string, payload: PushPayload) => Promise<PushResult>;
}

export interface AgendaTickSummary {
  requeuedStalled: number;
  failedStalled: number;
  messagesSent: number;
  messagesFailed: number;
  recurrencesCreated: number;
  teamRemindersSent: number;
  whatsappRemindersSent: number;
  whatsappRemindersFailed: number;
  taskRemindersSent: number;
  skippedOverlap?: boolean;
}

const MAX_ATTEMPTS = 3;
const STALLED_LOCK_MS = 5 * 60_000;
const BATCH_LIMIT = 50;

/**
 * Resolve ou cria a conversa direta do contato na conta informada.
 * Usado quando um envio agendado ou lembrete de compromisso foi criado
 * pela Agenda/Contato antes de existir conversa aberta.
 */
export async function findOrCreateDirectConversation(
  db: SupabaseClient,
  accountId: string,
  userId: string | null,
  contactId: string,
): Promise<string | null> {
  const findExisting = async () => {
    const { data } = await db
      .from("conversations")
      .select("id")
      .eq("account_id", accountId)
      .eq("contact_id", contactId)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    return (data?.id as string | undefined) ?? null;
  };

  const existing = await findExisting();
  if (existing) return existing;

  let ownerUserId = userId;
  if (!ownerUserId) {
    const { data: member } = await db
      .from("profiles")
      .select("user_id")
      .eq("account_id", accountId)
      .limit(1)
      .maybeSingle();
    ownerUserId = (member?.user_id as string | undefined) ?? null;
  }
  if (!ownerUserId) return null;

  const { data: created, error } = await db
    .from("conversations")
    .insert({
      account_id: accountId,
      user_id: ownerUserId,
      contact_id: contactId,
    })
    .select("id")
    .single();

  if (error) {
    if (isUniqueViolation(error)) {
      return await findExisting();
    }
    console.error("[agenda] erro ao criar conversa para contato:", error.message);
    return null;
  }

  return (created?.id as string | undefined) ?? null;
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

async function createTeamNotifications(
  db: SupabaseClient,
  params: {
    accountId: string;
    recipientUserIds: string[];
    type: "agenda_reminder" | "scheduled_message_failed";
    title: string;
    body: string;
    conversationId?: string | null;
    contactId?: string | null;
  },
): Promise<void> {
  const uniqueRecipients = Array.from(new Set(params.recipientUserIds));
  if (uniqueRecipients.length === 0) return;

  const rows = uniqueRecipients.map((userId) => ({
    account_id: params.accountId,
    user_id: userId,
    type: params.type,
    conversation_id: params.conversationId ?? null,
    contact_id: params.contactId ?? null,
    actor_user_id: null,
    title: params.title,
    body: params.body,
  }));

  const { error } = await db.from("notifications").insert(rows);
  if (error) {
    console.error("[agenda] falha ao inserir notificação:", error.message);
  }
}

/**
 * Destrava mensagens que ficaram em `sending` por mais de 5 minutos
 * (por exemplo, se o container reiniciou no meio de um envio).
 */
export async function requeueStalledScheduledMessages(
  db: SupabaseClient,
  now = new Date(),
): Promise<{ requeued: number; failed: number }> {
  const cutoffIso = new Date(now.getTime() - STALLED_LOCK_MS).toISOString();
  const { data: stalled, error } = await db
    .from("adapto_scheduled_messages")
    .select("id, attempts")
    .eq("status", "sending")
    .lt("locked_at", cutoffIso)
    .limit(BATCH_LIMIT);

  if (error || !stalled || stalled.length === 0) {
    return { requeued: 0, failed: 0 };
  }

  let requeued = 0;
  let failed = 0;
  for (const row of stalled as Array<{ id: string; attempts: number }>) {
    if ((row.attempts ?? 0) >= MAX_ATTEMPTS) {
      const { error: failErr } = await db
        .from("adapto_scheduled_messages")
        .update({
          status: "failed",
          locked_at: null,
          error_message:
            "Envio interrompido repetidas vezes. Use Reenviar na Agenda.",
        })
        .eq("id", row.id)
        .eq("status", "sending");
      if (!failErr) failed += 1;
    } else {
      const { error: reqErr } = await db
        .from("adapto_scheduled_messages")
        .update({
          status: "pending",
          locked_at: null,
        })
        .eq("id", row.id)
        .eq("status", "sending");
      if (!reqErr) requeued += 1;
    }
  }

  return { requeued, failed };
}

/**
 * Executa o envio de uma única mensagem já reivindicada (status = 'sending').
 */
async function executeClaimedScheduledMessage(
  db: SupabaseClient,
  row: ScheduledMessage,
  now: Date,
  deps: DispatcherDeps,
): Promise<{ ok: boolean; recurrenceCreated: boolean; errorMessage?: string }> {
  const sendMessage = deps.sendMessage ?? sendMessageToConversation;
  const sendPush = deps.sendPush ?? sendPushToAccount;

  try {
    let conversationId = row.conversation_id;
    if (!conversationId) {
      conversationId = await findOrCreateDirectConversation(
        db,
        row.account_id,
        row.created_by,
        row.contact_id,
      );
      if (!conversationId) {
        throw new Error(
          "Não foi possível localizar ou criar a conversa do contato.",
        );
      }
      await db
        .from("adapto_scheduled_messages")
        .update({ conversation_id: conversationId })
        .eq("id", row.id);
    }

    const normalizedAttachments = normalizeScheduledAttachments(row);
    const deliverySteps = planScheduledDeliverySteps(
      row.content_text,
      normalizedAttachments,
    );

    if (deliverySteps.length === 0) {
      throw new Error("Agendamento sem texto nem anexos válidos para envio.");
    }

    let lastMessageId: string | null = null;
    for (const step of deliverySteps) {
      const result = await sendMessage(db, row.account_id, {
        conversationId,
        messageType: step.messageType,
        contentText: step.contentText,
        mediaUrl: step.mediaUrl,
        filename: step.filename,
        senderId: row.created_by ?? undefined,
      });
      lastMessageId = result.messageId;
    }

    await db
      .from("adapto_scheduled_messages")
      .update({
        status: "sent",
        sent_at: now.toISOString(),
        sent_message_id: lastMessageId,
        locked_at: null,
        error_message: null,
      })
      .eq("id", row.id);

    let recurrenceCreated = false;
    if (row.recurrence && row.recurrence !== "none") {
      const nextScheduledFor = computeNextRecurrence({
        scheduledFor: row.scheduled_for,
        recurrence: row.recurrence,
        interval: row.recurrence_interval ?? 1,
        timezone: row.timezone || DEFAULT_TIMEZONE,
        until: row.recurrence_until,
      });

      if (nextScheduledFor) {
        const { error: nextErr } = await db
          .from("adapto_scheduled_messages")
          .insert({
            account_id: row.account_id,
            created_by: row.created_by,
            contact_id: row.contact_id,
            conversation_id: conversationId,
            deal_id: row.deal_id,
            message_type: row.message_type,
            content_text: row.content_text,
            media_url: row.media_url,
            media_path: row.media_path,
            filename: row.filename,
            attachments: normalizedAttachments,
            scheduled_for: nextScheduledFor,
            timezone: row.timezone || DEFAULT_TIMEZONE,
            recurrence: row.recurrence,
            recurrence_interval: row.recurrence_interval ?? 1,
            recurrence_until: row.recurrence_until,
            recurrence_parent_id: row.recurrence_parent_id ?? row.id,
            cancel_on_reply: row.cancel_on_reply,
            status: "pending",
          });
        if (nextErr) {
          console.error(
            "[agenda] erro ao agendar próxima recorrência:",
            nextErr.message,
          );
        } else {
          recurrenceCreated = true;
        }
      }
    }

    return { ok: true, recurrenceCreated };
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : "Erro desconhecido ao enviar mensagem agendada.";

    await db
      .from("adapto_scheduled_messages")
      .update({
        status: "failed",
        error_message: errorMessage.slice(0, 1000),
        locked_at: null,
      })
      .eq("id", row.id);

    const recipients = row.created_by
      ? [row.created_by]
      : await resolveAccountMemberUserIds(db, row.account_id);

    await createTeamNotifications(db, {
      accountId: row.account_id,
      recipientUserIds: recipients,
      type: "scheduled_message_failed",
      title: "Falha no envio agendado",
      body: errorMessage.slice(0, 220),
      conversationId: row.conversation_id,
      contactId: row.contact_id,
    });

    await sendPush(row.account_id, {
      title: "Falha no envio agendado",
      body: errorMessage.slice(0, 160),
      url: "/agenda",
    }).catch(() => undefined);

    return { ok: false, recurrenceCreated: false, errorMessage };
  }
}

/**
 * Reivindica e envia imediatamente uma mensagem agendada específica
 * (usado pelos botões "Enviar agora" e "Tentar novamente").
 */
export async function dispatchScheduledMessageNow(
  db: SupabaseClient,
  accountId: string,
  scheduledMessageId: string,
  deps: DispatcherDeps = {},
): Promise<{
  ok: boolean;
  notFound?: boolean;
  alreadyProcessed?: boolean;
  errorMessage?: string;
}> {
  const now = new Date();
  const { data: existing, error: fetchErr } = await db
    .from("adapto_scheduled_messages")
    .select("*")
    .eq("id", scheduledMessageId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (fetchErr || !existing) {
    return { ok: false, notFound: true, errorMessage: "Agendamento não encontrado." };
  }

  const row = existing as ScheduledMessage;
  if (row.status !== "pending" && row.status !== "failed") {
    return {
      ok: false,
      alreadyProcessed: true,
      errorMessage: "Esta mensagem não está disponível para envio.",
    };
  }

  const { data: claimed, error: claimErr } = await db
    .from("adapto_scheduled_messages")
    .update({
      status: "sending",
      locked_at: now.toISOString(),
      attempts: (row.attempts ?? 0) + 1,
      error_message: null,
    })
    .eq("id", row.id)
    .eq("account_id", accountId)
    .in("status", ["pending", "failed"])
    .select("*")
    .maybeSingle();

  if (claimErr || !claimed) {
    return {
      ok: false,
      alreadyProcessed: true,
      errorMessage: "O envio já está em andamento.",
    };
  }

  const res = await executeClaimedScheduledMessage(
    db,
    claimed as ScheduledMessage,
    now,
    deps,
  );
  return { ok: res.ok, errorMessage: res.errorMessage };
}

/**
 * Drena todas as mensagens agendadas vencidas (`scheduled_for <= now`).
 */
export async function processDueScheduledMessages(
  db: SupabaseClient,
  now = new Date(),
  deps: DispatcherDeps = {},
): Promise<{ sent: number; failed: number; recurrencesCreated: number }> {
  const nowIso = now.toISOString();
  const { data: dueRows, error } = await db
    .from("adapto_scheduled_messages")
    .select("*")
    .eq("status", "pending")
    .lte("scheduled_for", nowIso)
    .order("scheduled_for", { ascending: true })
    .limit(BATCH_LIMIT);

  if (error || !dueRows || dueRows.length === 0) {
    return { sent: 0, failed: 0, recurrencesCreated: 0 };
  }

  let sent = 0;
  let failed = 0;
  let recurrencesCreated = 0;

  for (const candidate of dueRows as ScheduledMessage[]) {
    // Claim atômico: se outra réplica/cron já pegou, 0 linhas voltam.
    const { data: claimed, error: claimErr } = await db
      .from("adapto_scheduled_messages")
      .update({
        status: "sending",
        locked_at: nowIso,
        attempts: (candidate.attempts ?? 0) + 1,
      })
      .eq("id", candidate.id)
      .eq("status", "pending")
      .select("*")
      .maybeSingle();

    if (claimErr || !claimed) continue;

    const outcome = await executeClaimedScheduledMessage(
      db,
      claimed as ScheduledMessage,
      now,
      deps,
    );
    if (outcome.ok) {
      sent += 1;
      if (outcome.recurrenceCreated) recurrencesCreated += 1;
    } else {
      failed += 1;
    }
  }

  return { sent, failed, recurrencesCreated };
}

/**
 * Processa lembretes vencidos de compromissos da Agenda:
 *   1. Lembrete interno (CRM notifications + OneSignal Push) para a equipe.
 *   2. Lembrete automático opcional no WhatsApp do cliente.
 */
export async function processDueAgendaReminders(
  db: SupabaseClient,
  now = new Date(),
  deps: DispatcherDeps = {},
): Promise<{
  teamRemindersSent: number;
  whatsappRemindersSent: number;
  whatsappRemindersFailed: number;
}> {
  const sendMessage = deps.sendMessage ?? sendMessageToConversation;
  const sendPush = deps.sendPush ?? sendPushToAccount;
  const nowIso = now.toISOString();

  let teamRemindersSent = 0;
  let whatsappRemindersSent = 0;
  let whatsappRemindersFailed = 0;

  // 1. Lembretes da equipe
  const { data: dueTeam } = await db
    .from("adapto_agenda_events")
    .select("*, contact:contacts(id, name, phone)")
    .eq("status", "scheduled")
    .is("reminder_sent_at", null)
    .not("reminder_at", "is", null)
    .lte("reminder_at", nowIso)
    .order("reminder_at", { ascending: true })
    .limit(BATCH_LIMIT);

  for (const row of (dueTeam ?? []) as AgendaEvent[]) {
    // Claim atômico via `reminder_sent_at IS NULL`
    const { data: claimed } = await db
      .from("adapto_agenda_events")
      .update({ reminder_sent_at: nowIso })
      .eq("id", row.id)
      .eq("status", "scheduled")
      .is("reminder_sent_at", null)
      .select("id")
      .maybeSingle();

    if (!claimed) continue;

    const recipients = row.assigned_to
      ? [row.assigned_to]
      : await resolveAccountMemberUserIds(db, row.account_id);

    const startFormatted = new Intl.DateTimeFormat("pt-BR", {
      timeZone: DEFAULT_TIMEZONE,
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(row.starts_at));

    const contactSuffix = row.contact?.name
      ? ` · ${row.contact.name}`
      : row.contact?.phone
        ? ` · ${row.contact.phone}`
        : "";

    const title = `Lembrete: ${row.title}`;
    const body = `${startFormatted}${contactSuffix}`;

    await createTeamNotifications(db, {
      accountId: row.account_id,
      recipientUserIds: recipients,
      type: "agenda_reminder",
      title,
      body,
      conversationId: row.conversation_id,
      contactId: row.contact_id,
    });

    await sendPush(row.account_id, {
      title,
      body,
      url: `/agenda?event=${row.id}`,
    }).catch(() => undefined);

    teamRemindersSent += 1;
  }

  // 2. Lembretes WhatsApp para o cliente
  const { data: dueWhatsapp } = await db
    .from("adapto_agenda_events")
    .select("*, contact:contacts(id, name, phone)")
    .eq("status", "scheduled")
    .eq("whatsapp_reminder_enabled", true)
    .eq("whatsapp_reminder_status", "pending")
    .not("whatsapp_reminder_at", "is", null)
    .lte("whatsapp_reminder_at", nowIso)
    .order("whatsapp_reminder_at", { ascending: true })
    .limit(BATCH_LIMIT);

  for (const row of (dueWhatsapp ?? []) as AgendaEvent[]) {
    const { data: claimed } = await db
      .from("adapto_agenda_events")
      .update({ whatsapp_reminder_status: "sending" })
      .eq("id", row.id)
      .eq("status", "scheduled")
      .eq("whatsapp_reminder_status", "pending")
      .select("id")
      .maybeSingle();

    if (!claimed) continue;

    try {
      let conversationId = row.conversation_id;
      if (!conversationId && row.contact_id) {
        conversationId = await findOrCreateDirectConversation(
          db,
          row.account_id,
          row.assigned_to ?? row.created_by,
          row.contact_id,
        );
      }

      if (!conversationId) {
        throw new Error(
          "Compromisso sem contato/conversa válida para enviar lembrete no WhatsApp.",
        );
      }

      const text = renderReminderTemplate(row.whatsapp_reminder_message, {
        contactName: row.contact?.name,
        title: row.title,
        startsAt: row.starts_at,
        timezone: DEFAULT_TIMEZONE,
      });

      const result = await sendMessage(db, row.account_id, {
        conversationId,
        messageType: "text",
        contentText: text,
        senderId: row.assigned_to ?? row.created_by ?? undefined,
      });

      await db
        .from("adapto_agenda_events")
        .update({
          conversation_id: conversationId,
          whatsapp_reminder_status: "sent",
          whatsapp_reminder_sent_at: nowIso,
          whatsapp_reminder_message_id: result.messageId,
          whatsapp_reminder_error: null,
        })
        .eq("id", row.id);

      whatsappRemindersSent += 1;
    } catch (err) {
      const errorMessage =
        err instanceof Error
          ? err.message
          : "Erro desconhecido ao enviar lembrete no WhatsApp.";

      await db
        .from("adapto_agenda_events")
        .update({
          whatsapp_reminder_status: "failed",
          whatsapp_reminder_error: errorMessage.slice(0, 1000),
        })
        .eq("id", row.id);

      const recipients = row.assigned_to
        ? [row.assigned_to]
        : row.created_by
          ? [row.created_by]
          : await resolveAccountMemberUserIds(db, row.account_id);

      await createTeamNotifications(db, {
        accountId: row.account_id,
        recipientUserIds: recipients,
        type: "scheduled_message_failed",
        title: `Lembrete WhatsApp falhou: ${row.title}`,
        body: errorMessage.slice(0, 220),
        conversationId: row.conversation_id,
        contactId: row.contact_id,
      });

      whatsappRemindersFailed += 1;
    }
  }

  return {
    teamRemindersSent,
    whatsappRemindersSent,
    whatsappRemindersFailed,
  };
}

/**
 * Cancela mensagens pendentes marcadas com `cancel_on_reply = true`
 * assim que o cliente envia uma mensagem real (não backfill histórico).
 */
export async function cancelScheduledMessagesOnInboundReply(
  db: SupabaseClient,
  params: {
    accountId: string;
    contactId: string;
    conversationId?: string | null;
    isBackfill?: boolean;
  },
): Promise<number> {
  if (params.isBackfill) return 0;

  try {
    const query = db
      .from("adapto_scheduled_messages")
      .update({
        status: "cancelled",
        cancel_reason: "contact_replied",
      })
      .eq("account_id", params.accountId)
      .eq("status", "pending")
      .eq("cancel_on_reply", true);

    const filtered = params.conversationId
      ? query.or(
          `conversation_id.eq.${params.conversationId},contact_id.eq.${params.contactId}`,
        )
      : query.eq("contact_id", params.contactId);

    const { data, error } = await filtered.select("id");
    if (error) {
      console.error(
        "[agenda] erro ao cancelar mensagens agendadas após resposta:",
        error.message,
      );
      return 0;
    }
    return data?.length ?? 0;
  } catch (err) {
    console.error("[agenda] exceção em cancelScheduledMessagesOnInboundReply:", err);
    return 0;
  }
}

let tickInFlight = false;

/**
 * Executa um ciclo completo do motor da Agenda (recupera travas, envia mensagens
 * vencidas e dispara lembretes vencidos) com proteção contra sobreposição local.
 */
export async function runAgendaTick(
  deps: DispatcherDeps = {},
): Promise<AgendaTickSummary> {
  if (tickInFlight) {
    return {
      requeuedStalled: 0,
      failedStalled: 0,
      messagesSent: 0,
      messagesFailed: 0,
      recurrencesCreated: 0,
      teamRemindersSent: 0,
      whatsappRemindersSent: 0,
      whatsappRemindersFailed: 0,
      taskRemindersSent: 0,
      skippedOverlap: true,
    };
  }

  tickInFlight = true;
  try {
    const db = supabaseAdmin();
    const now = new Date();

    const stalled = await requeueStalledScheduledMessages(db, now);
    const messages = await processDueScheduledMessages(db, now, deps);
    const reminders = await processDueAgendaReminders(db, now, deps);
    const taskReminders = await processDueTaskReminders(db, now, deps);

    return {
      requeuedStalled: stalled.requeued,
      failedStalled: stalled.failed,
      messagesSent: messages.sent,
      messagesFailed: messages.failed,
      recurrencesCreated: messages.recurrencesCreated,
      teamRemindersSent: reminders.teamRemindersSent,
      whatsappRemindersSent: reminders.whatsappRemindersSent,
      whatsappRemindersFailed: reminders.whatsappRemindersFailed,
      taskRemindersSent: taskReminders.taskRemindersSent,
    };
  } finally {
    tickInFlight = false;
  }
}
