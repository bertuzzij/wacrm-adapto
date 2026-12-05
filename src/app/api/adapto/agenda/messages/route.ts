import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  normalizeScheduledAttachments,
  normalizeTimezone,
  validateScheduledMessageInput,
} from "@/adapto/agenda/rules";
import {
  SCHEDULED_MESSAGE_STATUSES,
  type AgendaMemberSummary,
  type CreateScheduledMessageInput,
  type ScheduledMessage,
  type ScheduledMessageStatus,
} from "@/adapto/agenda/types";

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole("viewer");
    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const status = searchParams.get("status");
    const conversationId = searchParams.get("conversation_id");
    const contactId = searchParams.get("contact_id");
    const limitParam = Number(searchParams.get("limit") ?? "300");
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(1, Math.floor(limitParam)), 500)
      : 300;

    let query = supabase
      .from("adapto_scheduled_messages")
      .select(
        "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
      )
      .eq("account_id", accountId)
      .order("scheduled_for", { ascending: true })
      .limit(limit);

    if (from) query = query.gte("scheduled_for", from);
    if (to) query = query.lte("scheduled_for", to);
    if (
      status &&
      (SCHEDULED_MESSAGE_STATUSES as readonly string[]).includes(status)
    ) {
      query = query.eq("status", status as ScheduledMessageStatus);
    }
    if (conversationId) query = query.eq("conversation_id", conversationId);
    if (contactId) query = query.eq("contact_id", contactId);

    const [messagesRes, membersRes] = await Promise.all([
      query,
      supabase
        .from("profiles")
        .select("user_id, full_name, email, avatar_url")
        .eq("account_id", accountId),
    ]);

    if (messagesRes.error) {
      return NextResponse.json(
        { error: messagesRes.error.message },
        { status: 500 },
      );
    }

    const memberMap = new Map<string, AgendaMemberSummary>();
    for (const m of (membersRes.data ?? []) as AgendaMemberSummary[]) {
      if (m.user_id) memberMap.set(m.user_id, m);
    }

    const messages: ScheduledMessage[] = (
      (messagesRes.data ?? []) as ScheduledMessage[]
    ).map((m) => ({
      ...m,
      creator: m.created_by ? memberMap.get(m.created_by) ?? null : null,
    }));

    return NextResponse.json({ messages });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole("agent");
    const body = (await request.json()) as CreateScheduledMessageInput;

    const validation = validateScheduledMessageInput(body);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    let contactId = body.contact_id?.trim() || null;
    let conversationId = body.conversation_id?.trim() || null;
    const dealId = body.deal_id?.trim() || null;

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

    if (!contactId) {
      return NextResponse.json(
        { error: "Contato não identificado para o agendamento." },
        { status: 400 },
      );
    }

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

    const attachments = normalizeScheduledAttachments(body);
    const primaryAttachment = attachments[0] ?? null;
    const messageType = primaryAttachment ? primaryAttachment.kind : "text";
    const recurrence = body.recurrence ?? "none";

    const { data, error } = await supabase
      .from("adapto_scheduled_messages")
      .insert({
        account_id: accountId,
        created_by: userId,
        contact_id: contactId,
        conversation_id: conversationId,
        deal_id: dealId,
        message_type: messageType,
        content_text: body.content_text?.trim() || null,
        media_url: primaryAttachment?.media_url ?? null,
        media_path: primaryAttachment?.media_path ?? null,
        filename: primaryAttachment?.filename ?? null,
        attachments,
        scheduled_for: new Date(body.scheduled_for).toISOString(),
        timezone: normalizeTimezone(body.timezone),
        recurrence,
        recurrence_interval:
          recurrence === "none" ? 1 : (body.recurrence_interval ?? 1),
        recurrence_until:
          recurrence === "none" || !body.recurrence_until
            ? null
            : new Date(body.recurrence_until).toISOString(),
        cancel_on_reply: Boolean(body.cancel_on_reply),
        status: "pending",
      })
      .select(
        "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
      )
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ message: data }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
