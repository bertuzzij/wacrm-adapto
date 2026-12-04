import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  computeReminderAt,
  isAgendaEventStatus,
  isAgendaEventType,
  validateAgendaEventInput,
} from "@/adapto/agenda/rules";
import type {
  AgendaEvent,
  AgendaMemberSummary,
  CreateAgendaEventInput,
} from "@/adapto/agenda/types";

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole("viewer");
    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const status = searchParams.get("status");
    const eventType = searchParams.get("event_type");
    const assignedTo = searchParams.get("assigned_to");
    const contactId = searchParams.get("contact_id");
    const dealId = searchParams.get("deal_id");
    const limitParam = Number(searchParams.get("limit") ?? "300");
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(1, Math.floor(limitParam)), 500)
      : 300;

    let query = supabase
      .from("adapto_agenda_events")
      .select(
        "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
      )
      .eq("account_id", accountId)
      .order("starts_at", { ascending: true })
      .limit(limit);

    if (from) query = query.gte("starts_at", from);
    if (to) query = query.lte("starts_at", to);
    if (status && isAgendaEventStatus(status)) query = query.eq("status", status);
    if (eventType && isAgendaEventType(eventType)) {
      query = query.eq("event_type", eventType);
    }
    if (assignedTo) query = query.eq("assigned_to", assignedTo);
    if (contactId) query = query.eq("contact_id", contactId);
    if (dealId) query = query.eq("deal_id", dealId);

    const [eventsRes, membersRes] = await Promise.all([
      query,
      supabase
        .from("profiles")
        .select("user_id, full_name, email, avatar_url")
        .eq("account_id", accountId),
    ]);

    if (eventsRes.error) {
      return NextResponse.json(
        { error: eventsRes.error.message },
        { status: 500 },
      );
    }

    const memberMap = new Map<string, AgendaMemberSummary>();
    for (const m of (membersRes.data ?? []) as AgendaMemberSummary[]) {
      if (m.user_id) memberMap.set(m.user_id, m);
    }

    const events: AgendaEvent[] = ((eventsRes.data ?? []) as AgendaEvent[]).map(
      (ev) => ({
        ...ev,
        assignee: ev.assigned_to ? memberMap.get(ev.assigned_to) ?? null : null,
      }),
    );

    return NextResponse.json({
      events,
      members: Array.from(memberMap.values()),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole("agent");
    const body = (await request.json()) as CreateAgendaEventInput;

    const validation = validateAgendaEventInput(body);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    let contactId = body.contact_id?.trim() || null;
    let conversationId = body.conversation_id?.trim() || null;
    const dealId = body.deal_id?.trim() || null;
    const assignedTo = body.assigned_to?.trim() || userId;

    // Se vier conversation_id sem contact_id, resolve o contato da conversa
    if (conversationId) {
      const { data: conv } = await supabase
        .from("conversations")
        .select("id, contact_id")
        .eq("id", conversationId)
        .eq("account_id", accountId)
        .maybeSingle();
      if (!conv) {
        return NextResponse.json(
          { error: "Conversa não encontrada nesta conta." },
          { status: 404 },
        );
      }
      if (!contactId && conv.contact_id) {
        contactId = conv.contact_id as string;
      }
    }

    if (contactId) {
      const { data: contact } = await supabase
        .from("contacts")
        .select("id")
        .eq("id", contactId)
        .eq("account_id", accountId)
        .maybeSingle();
      if (!contact) {
        return NextResponse.json(
          { error: "Contato não encontrado nesta conta." },
          { status: 404 },
        );
      }
      if (!conversationId) {
        const { data: conv } = await supabase
          .from("conversations")
          .select("id")
          .eq("account_id", accountId)
          .eq("contact_id", contactId)
          .order("last_message_at", { ascending: false, nullsFirst: false })
          .limit(1)
          .maybeSingle();
        if (conv?.id) conversationId = conv.id as string;
      }
    }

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

    const startsAtIso = new Date(body.starts_at).toISOString();
    const endsAtIso = body.ends_at ? new Date(body.ends_at).toISOString() : null;

    const reminderMinutes =
      body.reminder_minutes_before === undefined
        ? 15
        : body.reminder_minutes_before;
    const reminderAt = computeReminderAt(startsAtIso, reminderMinutes);

    const waEnabled = Boolean(body.whatsapp_reminder_enabled && contactId);
    const waMinutes = waEnabled
      ? (body.whatsapp_reminder_minutes_before ?? 60)
      : null;
    const waReminderAt = waEnabled
      ? computeReminderAt(startsAtIso, waMinutes)
      : null;

    const { data, error } = await supabase
      .from("adapto_agenda_events")
      .insert({
        account_id: accountId,
        created_by: userId,
        assigned_to: assignedTo,
        contact_id: contactId,
        conversation_id: conversationId,
        deal_id: dealId,
        title: body.title.trim(),
        description: body.description?.trim() || null,
        event_type: body.event_type ?? "meeting",
        status: "scheduled",
        starts_at: startsAtIso,
        ends_at: endsAtIso,
        all_day: Boolean(body.all_day),
        color: body.color?.trim() || null,
        reminder_minutes_before: reminderMinutes,
        reminder_at: reminderAt,
        whatsapp_reminder_enabled: waEnabled,
        whatsapp_reminder_minutes_before: waMinutes,
        whatsapp_reminder_message: waEnabled
          ? body.whatsapp_reminder_message?.trim() || null
          : null,
        whatsapp_reminder_at: waReminderAt,
        whatsapp_reminder_status: waEnabled ? "pending" : "none",
      })
      .select(
        "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
      )
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ event: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
