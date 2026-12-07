import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  buildSourceMessagePreview,
  classifyTaskBucket,
  computeTaskReminderAt,
  isTaskOverdue,
  isTaskPriority,
  isTaskStatus,
  isTaskType,
  sanitizeChecklist,
  TASK_PREVIEW_MAX,
  validateCreateTaskInput,
} from "@/adapto/tasks/rules";
import { notifyTaskAssigned } from "@/adapto/tasks/server/dispatcher";
import {
  hydrateTaskRow,
  loadAccountMembersMap,
  resolveContactConversationPair,
  TASK_HYDRATED_SELECT,
} from "@/adapto/tasks/server/queries";
import type { CreateTaskInput, Task } from "@/adapto/tasks/types";

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole("viewer");
    const { searchParams } = new URL(request.url);

    // Resumo rápido para o badge da barra lateral
    if (searchParams.get("summary") === "1") {
      const { data, error } = await supabase
        .from("adapto_tasks")
        .select("status, due_at")
        .eq("account_id", accountId)
        .in("status", ["pending", "in_progress"])
        .limit(500);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      const now = new Date();
      let todayCount = 0;
      let overdueCount = 0;
      const rows = (data ?? []) as Array<Pick<Task, "status" | "due_at">>;
      for (const row of rows) {
        if (classifyTaskBucket(row, now) === "today") {
          todayCount += 1;
        }
        if (isTaskOverdue(row, now)) {
          overdueCount += 1;
        }
      }

      return NextResponse.json({
        summary: {
          todayCount,
          overdueCount,
          openCount: rows.length,
        },
      });
    }

    const status = searchParams.get("status");
    const openOnly = searchParams.get("open") === "1";
    const taskType = searchParams.get("task_type");
    const priority = searchParams.get("priority");
    const assignedTo = searchParams.get("assigned_to");
    const contactId = searchParams.get("contact_id");
    const conversationId = searchParams.get("conversation_id");
    const scheduledMessageId = searchParams.get("scheduled_message_id");
    const agendaEventId = searchParams.get("agenda_event_id");
    const dealId = searchParams.get("deal_id");
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const limitParam = Number(searchParams.get("limit") ?? "300");
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(1, Math.floor(limitParam)), 500)
      : 300;

    let query = supabase
      .from("adapto_tasks")
      .select(TASK_HYDRATED_SELECT)
      .eq("account_id", accountId)
      .order("due_at", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(limit);

    if (openOnly) {
      query = query.in("status", ["pending", "in_progress"]);
    } else if (status && isTaskStatus(status)) {
      query = query.eq("status", status);
    }
    if (taskType && isTaskType(taskType)) {
      query = query.eq("task_type", taskType);
    }
    if (priority && isTaskPriority(priority)) {
      query = query.eq("priority", priority);
    }
    if (assignedTo) {
      query = query.eq("assigned_to", assignedTo);
    }
    if (contactId) {
      query = query.or(
        `contact_id.eq.${contactId},target_contact_id.eq.${contactId}`,
      );
    }
    if (conversationId) {
      query = query.or(
        `conversation_id.eq.${conversationId},target_conversation_id.eq.${conversationId}`,
      );
    }
    if (scheduledMessageId) {
      query = query.eq("scheduled_message_id", scheduledMessageId);
    }
    if (agendaEventId) {
      query = query.eq("agenda_event_id", agendaEventId);
    }
    if (dealId) {
      query = query.eq("deal_id", dealId);
    }
    if (from) {
      query = query.gte("due_at", from);
    }
    if (to) {
      query = query.lte("due_at", to);
    }

    const [tasksRes, memberMap] = await Promise.all([
      query,
      loadAccountMembersMap(supabase, accountId),
    ]);

    if (tasksRes.error) {
      return NextResponse.json(
        { error: tasksRes.error.message },
        { status: 500 },
      );
    }

    const tasks = ((tasksRes.data ?? []) as unknown as Record<string, unknown>[]).map(
      (row) => hydrateTaskRow(row, memberMap),
    );

    return NextResponse.json({
      tasks,
      members: Array.from(memberMap.values()),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole("agent");
    const body = (await request.json()) as CreateTaskInput;

    const validation = validateCreateTaskInput(body);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    // Resolve contato/conversa principal (origem)
    const primaryPair = await resolveContactConversationPair(
      supabase,
      accountId,
      {
        contactId: body.contact_id?.trim() || null,
        conversationId: body.conversation_id?.trim() || null,
        label: "origem",
      },
    );
    if (!primaryPair.ok) {
      return NextResponse.json(
        { error: primaryPair.error },
        { status: primaryPair.status },
      );
    }

    // Resolve contato/conversa de destino (encaminhamento)
    const targetPair = await resolveContactConversationPair(
      supabase,
      accountId,
      {
        contactId: body.target_contact_id?.trim() || null,
        conversationId: body.target_conversation_id?.trim() || null,
        label: "destino",
      },
    );
    if (!targetPair.ok) {
      return NextResponse.json(
        { error: targetPair.error },
        { status: targetPair.status },
      );
    }

    let sourceMessageId = body.source_message_id?.trim() || null;
    let sourceMessagePreview = body.source_message_preview?.trim()
      ? body.source_message_preview.trim().slice(0, TASK_PREVIEW_MAX)
      : null;
    let contactId = primaryPair.contactId;
    let conversationId = primaryPair.conversationId;

    if (sourceMessageId) {
      const { data: msg } = await supabase
        .from("messages")
        .select(
          "id, conversation_id, content_type, content_text, conversations!inner(account_id, contact_id)",
        )
        .eq("id", sourceMessageId)
        .eq("conversations.account_id", accountId)
        .maybeSingle();

      if (!msg) {
        return NextResponse.json(
          { error: "Mensagem de origem não encontrada nesta conta." },
          { status: 404 },
        );
      }

      if (!sourceMessagePreview) {
        sourceMessagePreview = buildSourceMessagePreview({
          content_type: msg.content_type as string | null,
          content_text: msg.content_text as string | null,
        });
      }
      if (!conversationId && msg.conversation_id) {
        conversationId = msg.conversation_id as string;
      }
      const convMeta = Array.isArray(msg.conversations)
        ? msg.conversations[0]
        : msg.conversations;
      if (!contactId && convMeta && (convMeta as { contact_id?: string }).contact_id) {
        contactId = (convMeta as { contact_id: string }).contact_id;
      }
    } else {
      sourceMessageId = null;
    }

    const scheduledMessageId = body.scheduled_message_id?.trim() || null;
    if (scheduledMessageId) {
      const { data: sched } = await supabase
        .from("adapto_scheduled_messages")
        .select("id, contact_id, conversation_id")
        .eq("id", scheduledMessageId)
        .eq("account_id", accountId)
        .maybeSingle();
      if (!sched) {
        return NextResponse.json(
          { error: "Mensagem agendada não encontrada nesta conta." },
          { status: 404 },
        );
      }
      if (!contactId && sched.contact_id) {
        contactId = sched.contact_id as string;
      }
      if (!conversationId && sched.conversation_id) {
        conversationId = sched.conversation_id as string;
      }
    }

    const agendaEventId = body.agenda_event_id?.trim() || null;
    if (agendaEventId) {
      const { data: ev } = await supabase
        .from("adapto_agenda_events")
        .select("id")
        .eq("id", agendaEventId)
        .eq("account_id", accountId)
        .maybeSingle();
      if (!ev) {
        return NextResponse.json(
          { error: "Compromisso da Agenda não encontrado nesta conta." },
          { status: 404 },
        );
      }
    }

    const dealId = body.deal_id?.trim() || null;
    if (dealId) {
      const { data: deal } = await supabase
        .from("deals")
        .select("id")
        .eq("id", dealId)
        .eq("account_id", accountId)
        .maybeSingle();
      if (!deal) {
        return NextResponse.json(
          { error: "Negócio não encontrado nesta conta." },
          { status: 404 },
        );
      }
    }

    const dueAt = body.due_at ? new Date(body.due_at).toISOString() : null;
    const reminderMinutes =
      dueAt &&
      body.reminder_minutes_before !== undefined &&
      body.reminder_minutes_before !== null
        ? body.reminder_minutes_before
        : null;
    const reminderAt = computeTaskReminderAt(dueAt, reminderMinutes);
    const assignedTo =
      body.assigned_to === undefined ? userId : body.assigned_to?.trim() || null;
    const status = body.status ?? "pending";
    const completedAt =
      status === "completed" ? new Date().toISOString() : null;
    const completedBy = status === "completed" ? userId : null;

    const { data: inserted, error: insertErr } = await supabase
      .from("adapto_tasks")
      .insert({
        account_id: accountId,
        created_by: userId,
        assigned_to: assignedTo,
        title: body.title.trim(),
        description: body.description?.trim() || null,
        task_type: body.task_type ?? "reminder",
        status,
        priority: body.priority ?? "medium",
        due_at: dueAt,
        reminder_minutes_before: reminderMinutes,
        reminder_at: reminderAt,
        contact_id: contactId,
        conversation_id: conversationId,
        source_message_id: sourceMessageId,
        source_message_preview: sourceMessagePreview,
        target_contact_id: targetPair.contactId,
        target_conversation_id: targetPair.conversationId,
        scheduled_message_id: scheduledMessageId,
        agenda_event_id: agendaEventId,
        deal_id: dealId,
        checklist: sanitizeChecklist(body.checklist),
        completed_at: completedAt,
        completed_by: completedBy,
      })
      .select(TASK_HYDRATED_SELECT)
      .single();

    if (insertErr || !inserted) {
      return NextResponse.json(
        { error: insertErr?.message ?? "Falha ao criar tarefa." },
        { status: 500 },
      );
    }

    const memberMap = await loadAccountMembersMap(supabase, accountId);
    const task = hydrateTaskRow(
      inserted as unknown as Record<string, unknown>,
      memberMap,
    );

    if (assignedTo && assignedTo !== userId) {
      void notifyTaskAssigned(supabase, {
        accountId,
        taskId: task.id,
        taskTitle: task.title,
        assigneeUserId: assignedTo,
        actorUserId: userId,
        conversationId: task.conversation_id,
        contactId: task.contact_id,
      }).catch(() => undefined);
    }

    return NextResponse.json({ task }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
