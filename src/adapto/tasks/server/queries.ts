import type { SupabaseClient } from "@supabase/supabase-js";
import type { AgendaMemberSummary } from "@/adapto/agenda/types";
import { sanitizeChecklist } from "../rules";
import type { Task } from "../types";

export const TASK_HYDRATED_SELECT = `
  *,
  contact:contacts!adapto_tasks_contact_id_fkey(id, name, phone, wa_username, avatar_url),
  target_contact:contacts!adapto_tasks_target_contact_id_fkey(id, name, phone, wa_username, avatar_url),
  scheduled_message:adapto_scheduled_messages(id, contact_id, conversation_id, message_type, content_text, filename, attachments, scheduled_for, status),
  agenda_event:adapto_agenda_events(id, title, event_type, status, starts_at),
  deal:deals(id, title, value, status)
`.trim();

function pickSingle<T>(val: T | T[] | null | undefined): T | null {
  if (!val) return null;
  return Array.isArray(val) ? (val[0] ?? null) : val;
}

export function hydrateTaskRow(
  raw: Record<string, unknown>,
  memberMap: Map<string, AgendaMemberSummary>,
): Task {
  const assignedTo =
    typeof raw.assigned_to === "string" ? raw.assigned_to : null;
  return {
    ...(raw as unknown as Task),
    checklist: sanitizeChecklist(raw.checklist),
    contact: pickSingle(raw.contact as Task["contact"]),
    target_contact: pickSingle(raw.target_contact as Task["target_contact"]),
    scheduled_message: pickSingle(
      raw.scheduled_message as Task["scheduled_message"],
    ),
    agenda_event: pickSingle(raw.agenda_event as Task["agenda_event"]),
    deal: pickSingle(raw.deal as Task["deal"]),
    assignee: assignedTo ? (memberMap.get(assignedTo) ?? null) : null,
  };
}

export async function loadAccountMembersMap(
  supabase: SupabaseClient,
  accountId: string,
): Promise<Map<string, AgendaMemberSummary>> {
  const { data } = await supabase
    .from("profiles")
    .select("user_id, full_name, email, avatar_url")
    .eq("account_id", accountId);

  const map = new Map<string, AgendaMemberSummary>();
  for (const m of (data ?? []) as AgendaMemberSummary[]) {
    if (m.user_id) map.set(m.user_id, m);
  }
  return map;
}

/**
 * Valida e resolve o par `(contactId, conversationId)` garantindo pertencimento
 * à conta (`accountId`). Quando só um dos lados é informado, resolve o outro
 * automaticamente quando possível.
 */
export async function resolveContactConversationPair(
  supabase: SupabaseClient,
  accountId: string,
  input: {
    contactId: string | null;
    conversationId: string | null;
    label: string;
  },
): Promise<
  | { ok: true; contactId: string | null; conversationId: string | null }
  | { ok: false; error: string; status: number }
> {
  let { contactId, conversationId } = input;

  if (conversationId) {
    const { data: conv } = await supabase
      .from("conversations")
      .select("id, contact_id")
      .eq("id", conversationId)
      .eq("account_id", accountId)
      .maybeSingle();

    if (!conv) {
      return {
        ok: false,
        error: `Conversa (${input.label}) não encontrada nesta conta.`,
        status: 404,
      };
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
      return {
        ok: false,
        error: `Contato (${input.label}) não encontrado nesta conta.`,
        status: 404,
      };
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

  return { ok: true, contactId, conversationId };
}
