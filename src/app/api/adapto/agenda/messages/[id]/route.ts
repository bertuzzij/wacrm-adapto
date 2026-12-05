import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  canEditScheduledMessage,
  normalizeScheduledAttachments,
  normalizeTimezone,
  validateScheduledMessageInput,
} from "@/adapto/agenda/rules";
import { dispatchScheduledMessageNow } from "@/adapto/agenda/server/dispatcher";
import type { ScheduledMessage } from "@/adapto/agenda/types";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const CHAT_MEDIA_BUCKET = "chat-media";

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole("agent");
    const { id } = await context.params;
    const body = (await request.json()) as Record<string, unknown>;

    const { data: existing, error: fetchErr } = await supabase
      .from("adapto_scheduled_messages")
      .select("*")
      .eq("id", id)
      .eq("account_id", accountId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json(
        { error: "Mensagem agendada não encontrada." },
        { status: 404 },
      );
    }

    const current = existing as ScheduledMessage;
    const action = typeof body.action === "string" ? body.action : null;

    if (action === "cancel") {
      if (current.status !== "pending") {
        return NextResponse.json(
          { error: "Apenas mensagens pendentes podem ser canceladas." },
          { status: 409 },
        );
      }
      const { data, error } = await supabase
        .from("adapto_scheduled_messages")
        .update({
          status: "cancelled",
          cancel_reason: "user_cancelled",
        })
        .eq("id", id)
        .eq("account_id", accountId)
        .eq("status", "pending")
        .select(
          "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
        )
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      return NextResponse.json({ message: data });
    }

    if (action === "send_now" || action === "retry") {
      const outcome = await dispatchScheduledMessageNow(
        supabaseAdmin(),
        accountId,
        id,
      );
      if (outcome.notFound) {
        return NextResponse.json(
          { error: outcome.errorMessage ?? "Agendamento não encontrado." },
          { status: 404 },
        );
      }
      if (outcome.alreadyProcessed) {
        return NextResponse.json(
          { error: outcome.errorMessage ?? "Envio já processado." },
          { status: 409 },
        );
      }
      const { data: refreshed } = await supabase
        .from("adapto_scheduled_messages")
        .select(
          "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
        )
        .eq("id", id)
        .eq("account_id", accountId)
        .maybeSingle();

      if (!outcome.ok) {
        return NextResponse.json(
          {
            error: outcome.errorMessage ?? "Falha ao enviar mensagem.",
            message: refreshed,
          },
          { status: 502 },
        );
      }
      return NextResponse.json({ message: refreshed, sent: true });
    }

    if (!canEditScheduledMessage(current.status)) {
      return NextResponse.json(
        { error: "Esta mensagem não pode mais ser editada." },
        { status: 409 },
      );
    }

    const mergedText =
      body.content_text !== undefined
        ? ((body.content_text as string | null) ?? null)
        : current.content_text;
    const mergedAttachments =
      body.attachments !== undefined
        ? normalizeScheduledAttachments({ attachments: body.attachments })
        : body.media_url !== undefined || body.message_type !== undefined
          ? normalizeScheduledAttachments({
              message_type:
                typeof body.message_type === "string"
                  ? body.message_type
                  : current.message_type,
              media_url:
                body.media_url !== undefined
                  ? ((body.media_url as string | null) ?? null)
                  : current.media_url,
              media_path:
                body.media_path !== undefined
                  ? ((body.media_path as string | null) ?? null)
                  : current.media_path,
              filename:
                body.filename !== undefined
                  ? ((body.filename as string | null) ?? null)
                  : current.filename,
            })
          : normalizeScheduledAttachments(current);

    const primaryAttachment = mergedAttachments[0] ?? null;
    const mergedType = primaryAttachment ? primaryAttachment.kind : "text";
    const mergedScheduledFor =
      typeof body.scheduled_for === "string"
        ? body.scheduled_for
        : current.scheduled_for;
    const mergedRecurrence =
      typeof body.recurrence === "string"
        ? body.recurrence
        : current.recurrence;
    const mergedInterval =
      typeof body.recurrence_interval === "number"
        ? body.recurrence_interval
        : current.recurrence_interval;
    const mergedUntil =
      body.recurrence_until !== undefined
        ? ((body.recurrence_until as string | null) ?? null)
        : current.recurrence_until;

    const validation = validateScheduledMessageInput({
      contact_id: current.contact_id,
      conversation_id: current.conversation_id,
      content_text: mergedText,
      attachments: mergedAttachments,
      scheduled_for: mergedScheduledFor,
      recurrence: mergedRecurrence as ScheduledMessage["recurrence"],
      recurrence_interval: mergedInterval,
      recurrence_until: mergedUntil,
    });
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("adapto_scheduled_messages")
      .update({
        message_type: mergedType,
        content_text: mergedText?.trim() || null,
        media_url: primaryAttachment?.media_url ?? null,
        media_path: primaryAttachment?.media_path ?? null,
        filename: primaryAttachment?.filename ?? null,
        attachments: mergedAttachments,
        scheduled_for: new Date(mergedScheduledFor).toISOString(),
        timezone:
          typeof body.timezone === "string"
            ? normalizeTimezone(body.timezone)
            : current.timezone,
        recurrence: mergedRecurrence,
        recurrence_interval: mergedRecurrence === "none" ? 1 : mergedInterval,
        recurrence_until:
          mergedRecurrence === "none" || !mergedUntil
            ? null
            : new Date(mergedUntil).toISOString(),
        cancel_on_reply:
          body.cancel_on_reply !== undefined
            ? Boolean(body.cancel_on_reply)
            : current.cancel_on_reply,
        // Se estava `failed` e o usuário editou/reagendou, volta para `pending`.
        status: "pending",
        error_message: null,
        cancel_reason: null,
      })
      .eq("id", id)
      .eq("account_id", accountId)
      .select(
        "*, contact:contacts(id, name, phone, wa_username, avatar_url), deal:deals(id, title, value, status)",
      )
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ message: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { supabase, accountId } = await requireRole("agent");
    const { id } = await context.params;

    const { data: existing } = await supabase
      .from("adapto_scheduled_messages")
      .select("id, status, media_path, attachments")
      .eq("id", id)
      .eq("account_id", accountId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json(
        { error: "Mensagem agendada não encontrada." },
        { status: 404 },
      );
    }

    const { error } = await supabase
      .from("adapto_scheduled_messages")
      .delete()
      .eq("id", id)
      .eq("account_id", accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // GC best-effort dos arquivos em chat-media se nunca foram enviados e
    // nenhuma outra ocorrência recorrente depende deles.
    if (existing.status !== "sent") {
      const candidatePaths = new Set<string>();
      const legacyPath = existing.media_path as string | null;
      if (legacyPath) candidatePaths.add(legacyPath);
      for (const att of normalizeScheduledAttachments({
        attachments: existing.attachments,
      })) {
        if (att.media_path) candidatePaths.add(att.media_path);
      }

      for (const path of candidatePaths) {
        const { count } = await supabase
          .from("adapto_scheduled_messages")
          .select("id", { count: "exact", head: true })
          .eq("account_id", accountId)
          .or(`media_path.eq.${path},attachments.cs.[{"media_path":"${path}"}]`);

        if ((count ?? 0) === 0) {
          await supabase.storage
            .from(CHAT_MEDIA_BUCKET)
            .remove([path])
            .catch(() => undefined);
        }
      }
    }

    return NextResponse.json({ deleted: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
