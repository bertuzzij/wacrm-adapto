import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  computeReminderAt,
  isAgendaEventStatus,
  isAgendaEventType,
  validateAgendaEventInput,
} from "@/adapto/agenda/rules";
import type { AgendaEvent } from "@/adapto/agenda/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole("agent");
    const { id } = await context.params;
    const body = (await request.json()) as Record<string, unknown>;

    const { data: existing, error: fetchErr } = await supabase
      .from("adapto_agenda_events")
      .select("*")
      .eq("id", id)
      .eq("account_id", accountId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json(
        { error: "Compromisso não encontrado." },
        { status: 404 },
      );
    }

    const current = existing as AgendaEvent;

    // Ação rápida de status (ex.: concluir, reabrir, cancelar)
    if (
      typeof body.status === "string" &&
      Object.keys(body).length === 1
    ) {
      if (!isAgendaEventStatus(body.status)) {
        return NextResponse.json({ error: "Status inválido." }, { status: 400 });
      }
      const nextStatus = body.status;
      const patch: Record<string, unknown> = {
        status: nextStatus,
        completed_at: nextStatus === "completed" ? new Date().toISOString() : null,
      };
      if (
        nextStatus !== "scheduled" &&
        current.whatsapp_reminder_status === "pending"
      ) {
        patch.whatsapp_reminder_status = "cancelled";
      } else if (
        nextStatus === "scheduled" &&
        current.whatsapp_reminder_enabled &&
        current.whatsapp_reminder_status === "cancelled"
      ) {
        patch.whatsapp_reminder_status = "pending";
      }

      const { data, error } = await supabase
        .from("adapto_agenda_events")
        .update(patch)
        .eq("id", id)
        .eq("account_id", accountId)
        .select(
          "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
        )
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ event: data });
    }

    const mergedTitle =
      typeof body.title === "string" ? body.title : current.title;
    const mergedStartsAt =
      typeof body.starts_at === "string" ? body.starts_at : current.starts_at;
    const mergedEndsAt =
      body.ends_at !== undefined
        ? (body.ends_at as string | null)
        : current.ends_at;
    const mergedEventType =
      typeof body.event_type === "string"
        ? body.event_type
        : current.event_type;
    const mergedContactId =
      body.contact_id !== undefined
        ? ((body.contact_id as string | null)?.trim() || null)
        : current.contact_id;
    const mergedConversationId =
      body.conversation_id !== undefined
        ? ((body.conversation_id as string | null)?.trim() || null)
        : current.conversation_id;
    const mergedDealId =
      body.deal_id !== undefined
        ? ((body.deal_id as string | null)?.trim() || null)
        : current.deal_id;
    const mergedReminderMinutes =
      body.reminder_minutes_before !== undefined
        ? (body.reminder_minutes_before as number | null)
        : current.reminder_minutes_before;
    const mergedWaEnabled =
      body.whatsapp_reminder_enabled !== undefined
        ? Boolean(body.whatsapp_reminder_enabled)
        : current.whatsapp_reminder_enabled;
    const mergedWaMinutes =
      body.whatsapp_reminder_minutes_before !== undefined
        ? (body.whatsapp_reminder_minutes_before as number | null)
        : current.whatsapp_reminder_minutes_before;
    const mergedWaMessage =
      body.whatsapp_reminder_message !== undefined
        ? ((body.whatsapp_reminder_message as string | null) ?? null)
        : current.whatsapp_reminder_message;

    if (!isAgendaEventType(mergedEventType)) {
      return NextResponse.json(
        { error: "Tipo de compromisso inválido." },
        { status: 400 },
      );
    }

    const validation = validateAgendaEventInput({
      title: mergedTitle,
      event_type: mergedEventType,
      starts_at: mergedStartsAt,
      ends_at: mergedEndsAt,
      contact_id: mergedContactId,
      conversation_id: mergedConversationId,
      reminder_minutes_before: mergedReminderMinutes,
      whatsapp_reminder_enabled: mergedWaEnabled,
      whatsapp_reminder_minutes_before: mergedWaMinutes,
      whatsapp_reminder_message: mergedWaMessage,
    });
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const startsAtIso = new Date(mergedStartsAt).toISOString();
    const endsAtIso = mergedEndsAt ? new Date(mergedEndsAt).toISOString() : null;
    const reminderAt = computeReminderAt(startsAtIso, mergedReminderMinutes);
    const waReminderAt = mergedWaEnabled
      ? computeReminderAt(startsAtIso, mergedWaMinutes)
      : null;

    const timingChanged =
      startsAtIso !== current.starts_at ||
      mergedReminderMinutes !== current.reminder_minutes_before;
    const waTimingChanged =
      startsAtIso !== current.starts_at ||
      mergedWaEnabled !== current.whatsapp_reminder_enabled ||
      mergedWaMinutes !== current.whatsapp_reminder_minutes_before ||
      mergedWaMessage !== current.whatsapp_reminder_message;

    let nextConversationId = mergedConversationId;
    if (mergedContactId && mergedContactId !== current.contact_id && !body.conversation_id) {
      const { data: conv } = await supabase
        .from("conversations")
        .select("id")
        .eq("account_id", accountId)
        .eq("contact_id", mergedContactId)
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      nextConversationId = (conv?.id as string | undefined) ?? null;
    }

    const nextStatus =
      typeof body.status === "string" && isAgendaEventStatus(body.status)
        ? body.status
        : current.status;

    const patch: Record<string, unknown> = {
      title: mergedTitle.trim(),
      description:
        body.description !== undefined
          ? ((body.description as string | null)?.trim() || null)
          : current.description,
      event_type: mergedEventType,
      status: nextStatus,
      starts_at: startsAtIso,
      ends_at: endsAtIso,
      all_day:
        body.all_day !== undefined ? Boolean(body.all_day) : current.all_day,
      color:
        body.color !== undefined
          ? ((body.color as string | null)?.trim() || null)
          : current.color,
      assigned_to:
        body.assigned_to !== undefined
          ? ((body.assigned_to as string | null)?.trim() || null)
          : current.assigned_to,
      contact_id: mergedContactId,
      conversation_id: nextConversationId,
      deal_id: mergedDealId,
      reminder_minutes_before: mergedReminderMinutes,
      reminder_at: reminderAt,
      whatsapp_reminder_enabled: mergedWaEnabled,
      whatsapp_reminder_minutes_before: mergedWaEnabled ? mergedWaMinutes : null,
      whatsapp_reminder_message: mergedWaEnabled
        ? mergedWaMessage?.trim() || null
        : null,
      whatsapp_reminder_at: waReminderAt,
    };

    if (nextStatus === "completed" && current.status !== "completed") {
      patch.completed_at = new Date().toISOString();
    } else if (nextStatus !== "completed") {
      patch.completed_at = null;
    }

    if (timingChanged && reminderAt && new Date(reminderAt).getTime() > Date.now()) {
      patch.reminder_sent_at = null;
    }

    if (!mergedWaEnabled) {
      patch.whatsapp_reminder_status = "none";
      patch.whatsapp_reminder_error = null;
    } else if (nextStatus !== "scheduled") {
      if (current.whatsapp_reminder_status === "pending") {
        patch.whatsapp_reminder_status = "cancelled";
      }
    } else if (
      waTimingChanged &&
      current.whatsapp_reminder_status !== "sent"
    ) {
      patch.whatsapp_reminder_status = "pending";
      patch.whatsapp_reminder_error = null;
    }

    const { data, error } = await supabase
      .from("adapto_agenda_events")
      .update(patch)
      .eq("id", id)
      .eq("account_id", accountId)
      .select(
        "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
      )
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ event: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole("agent");
    const { id } = await context.params;

    const { error } = await supabase
      .from("adapto_agenda_events")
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
