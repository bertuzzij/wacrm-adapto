import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  computeTaskReminderAt,
  isTaskPriority,
  isTaskStatus,
  isTaskType,
  sanitizeChecklist,
  TASK_PREVIEW_MAX,
  validateUpdateTaskInput,
} from "@/adapto/tasks/rules";
import { notifyTaskAssigned } from "@/adapto/tasks/server/dispatcher";
import {
  hydrateTaskRow,
  loadAccountMembersMap,
  resolveContactConversationPair,
  TASK_HYDRATED_SELECT,
} from "@/adapto/tasks/server/queries";
import type { Task, UpdateTaskInput } from "@/adapto/tasks/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole("viewer");
    const { id } = await context.params;

    const [taskRes, memberMap] = await Promise.all([
      supabase
        .from("adapto_tasks")
        .select(TASK_HYDRATED_SELECT)
        .eq("id", id)
        .eq("account_id", accountId)
        .maybeSingle(),
      loadAccountMembersMap(supabase, accountId),
    ]);

    if (taskRes.error || !taskRes.data) {
      return NextResponse.json(
        { error: "Tarefa não encontrada." },
        { status: 404 },
      );
    }

    const task = hydrateTaskRow(
      taskRes.data as unknown as Record<string, unknown>,
      memberMap,
    );
    return NextResponse.json({ task });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { supabase, accountId, userId } = await requireRole("agent");
    const { id } = await context.params;
    const body = (await request.json()) as UpdateTaskInput;

    const validation = validateUpdateTaskInput(body);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const { data: existing, error: fetchErr } = await supabase
      .from("adapto_tasks")
      .select("*")
      .eq("id", id)
      .eq("account_id", accountId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json(
        { error: "Tarefa não encontrada." },
        { status: 404 },
      );
    }

    const current = existing as Task;
    const patch: Record<string, unknown> = {};

    if (body.title !== undefined) patch.title = body.title.trim();
    if (body.description !== undefined) {
      patch.description = body.description?.trim() || null;
    }
    if (body.task_type !== undefined && isTaskType(body.task_type)) {
      patch.task_type = body.task_type;
    }
    if (body.priority !== undefined && isTaskPriority(body.priority)) {
      patch.priority = body.priority;
    }
    if (body.status !== undefined && isTaskStatus(body.status)) {
      patch.status = body.status;
      if (body.status === "completed") {
        patch.completed_at = new Date().toISOString();
        patch.completed_by = userId;
      } else {
        patch.completed_at = null;
        patch.completed_by = null;
      }
    }

    if (body.checklist !== undefined) {
      patch.checklist = sanitizeChecklist(body.checklist);
    }

    if (body.assigned_to !== undefined) {
      patch.assigned_to = body.assigned_to?.trim() || null;
    }

    // Recalcula prazo + lembrete
    const dueChanged = body.due_at !== undefined;
    const reminderChanged = body.reminder_minutes_before !== undefined;
    if (dueChanged || reminderChanged) {
      const nextDueAt = dueChanged
        ? body.due_at
          ? new Date(body.due_at).toISOString()
          : null
        : current.due_at;
      const nextReminderMins = !nextDueAt
        ? null
        : reminderChanged
          ? body.reminder_minutes_before ?? null
          : current.reminder_minutes_before;
      const nextReminderAt = computeTaskReminderAt(nextDueAt, nextReminderMins);

      patch.due_at = nextDueAt;
      patch.reminder_minutes_before = nextReminderMins;
      patch.reminder_at = nextReminderAt;
      // Se mudou o horário do lembrete para o futuro (ou limpou), permite novo disparo
      if (
        !nextReminderAt ||
        new Date(nextReminderAt).getTime() > Date.now()
      ) {
        patch.reminder_sent_at = null;
      }
    }

    // Contato/conversa principal
    if (body.contact_id !== undefined || body.conversation_id !== undefined) {
      const primaryPair = await resolveContactConversationPair(
        supabase,
        accountId,
        {
          contactId:
            body.contact_id !== undefined
              ? body.contact_id?.trim() || null
              : current.contact_id,
          conversationId:
            body.conversation_id !== undefined
              ? body.conversation_id?.trim() || null
              : body.contact_id === null
                ? null
                : current.conversation_id,
          label: "origem",
        },
      );
      if (!primaryPair.ok) {
        return NextResponse.json(
          { error: primaryPair.error },
          { status: primaryPair.status },
        );
      }
      patch.contact_id = primaryPair.contactId;
      patch.conversation_id = primaryPair.conversationId;
    }

    // Contato/conversa de destino (encaminhamento)
    if (
      body.target_contact_id !== undefined ||
      body.target_conversation_id !== undefined
    ) {
      const targetPair = await resolveContactConversationPair(
        supabase,
        accountId,
        {
          contactId:
            body.target_contact_id !== undefined
              ? body.target_contact_id?.trim() || null
              : current.target_contact_id,
          conversationId:
            body.target_conversation_id !== undefined
              ? body.target_conversation_id?.trim() || null
              : body.target_contact_id === null
                ? null
                : current.target_conversation_id,
          label: "destino",
        },
      );
      if (!targetPair.ok) {
        return NextResponse.json(
          { error: targetPair.error },
          { status: targetPair.status },
        );
      }
      patch.target_contact_id = targetPair.contactId;
      patch.target_conversation_id = targetPair.conversationId;
    }

    if (body.source_message_preview !== undefined) {
      patch.source_message_preview = body.source_message_preview?.trim()
        ? body.source_message_preview.trim().slice(0, TASK_PREVIEW_MAX)
        : null;
    }

    if (body.scheduled_message_id !== undefined) {
      const nextSchedId = body.scheduled_message_id?.trim() || null;
      if (nextSchedId) {
        const { data: sched } = await supabase
          .from("adapto_scheduled_messages")
          .select("id")
          .eq("id", nextSchedId)
          .eq("account_id", accountId)
          .maybeSingle();
        if (!sched) {
          return NextResponse.json(
            { error: "Mensagem agendada não encontrada nesta conta." },
            { status: 404 },
          );
        }
      }
      patch.scheduled_message_id = nextSchedId;
    }

    if (body.agenda_event_id !== undefined) {
      const nextEvId = body.agenda_event_id?.trim() || null;
      if (nextEvId) {
        const { data: ev } = await supabase
          .from("adapto_agenda_events")
          .select("id")
          .eq("id", nextEvId)
          .eq("account_id", accountId)
          .maybeSingle();
        if (!ev) {
          return NextResponse.json(
            { error: "Compromisso da Agenda não encontrado nesta conta." },
            { status: 404 },
          );
        }
      }
      patch.agenda_event_id = nextEvId;
    }

    if (body.deal_id !== undefined) {
      const nextDealId = body.deal_id?.trim() || null;
      if (nextDealId) {
        const { data: deal } = await supabase
          .from("deals")
          .select("id")
          .eq("id", nextDealId)
          .eq("account_id", accountId)
          .maybeSingle();
        if (!deal) {
          return NextResponse.json(
            { error: "Negócio não encontrado nesta conta." },
            { status: 404 },
          );
        }
      }
      patch.deal_id = nextDealId;
    }

    const { data: updated, error: updateErr } = await supabase
      .from("adapto_tasks")
      .update(patch)
      .eq("id", id)
      .eq("account_id", accountId)
      .select(TASK_HYDRATED_SELECT)
      .single();

    if (updateErr || !updated) {
      return NextResponse.json(
        { error: updateErr?.message ?? "Falha ao atualizar tarefa." },
        { status: 500 },
      );
    }

    const memberMap = await loadAccountMembersMap(supabase, accountId);
    const task = hydrateTaskRow(
      updated as unknown as Record<string, unknown>,
      memberMap,
    );

    const reassignedTo =
      body.assigned_to !== undefined &&
      task.assigned_to &&
      task.assigned_to !== current.assigned_to &&
      task.assigned_to !== userId
        ? task.assigned_to
        : null;

    if (reassignedTo) {
      void notifyTaskAssigned(supabase, {
        accountId,
        taskId: task.id,
        taskTitle: task.title,
        assigneeUserId: reassignedTo,
        actorUserId: userId,
        conversationId: task.conversation_id,
        contactId: task.contact_id,
      }).catch(() => undefined);
    }

    return NextResponse.json({ task });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole("agent");
    const { id } = await context.params;

    const { error } = await supabase
      .from("adapto_tasks")
      .delete()
      .eq("id", id)
      .eq("account_id", accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ deleted: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
