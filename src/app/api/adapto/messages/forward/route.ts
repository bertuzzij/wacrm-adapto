// ============================================================
// POST /api/adapto/messages/forward
//
// Encaminha uma ou mais mensagens (em ordem cronológica) para até 5
// destinos (conversas/grupos existentes, contatos sem conversa ou
// números de telefone digitados na hora).
//
// Usa `POST /api/forwardMessage` do WAHA (nativo no GOWS 2026.9.1+),
// com fallback automático para envio de texto/mídia quando uma mensagem
// muito antiga não estiver mais no store interno do WAHA.
// ============================================================

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  wahaForwardMessage,
  wahaSendMedia,
  wahaSendText,
  toChatId,
} from '@/lib/whatsapp/waha';
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe';
import { reopenClosedConversation } from '@/lib/conversations/reopen';
import { conversationKindForContactPhone } from '@/adapto/inbox/start-conversation';
import { groupChatIdFromPhoneKey } from '@/adapto/whatsapp-groups/identity';
import {
  MAX_FORWARD_MESSAGES,
  MAX_FORWARD_TARGETS,
  canForwardMessage,
  normalizePhoneTarget,
  previewTextForForwardedMessage,
  sortMessagesForForward,
} from '@/adapto/inbox/forward/rules';
import { getT } from '@/lib/i18n/translate';
import { getWhatsAppGateway } from '@/adapto/whatsapp-gateways/server';
import { AstraCallsError, astraBareMessageId, astraSend } from '@/adapto/whatsapp-gateways/astracalls';

const t = getT('Api');

export type ForwardTargetInput =
  | { kind: 'conversation'; conversation_id: string }
  | { kind: 'contact'; contact_id: string }
  | { kind: 'phone'; phone: string };

interface SourceMessageRow {
  id: string;
  conversation_id: string;
  content_type: string;
  content_text: string | null;
  media_url: string | null;
  media_type: string | null;
  message_id: string | null;
  status: string;
  deleted_at: string | null;
  created_at: string;
  conversations: { account_id: string } | { account_id: string }[] | null;
}

interface ResolvedTarget {
  label: string;
  conversationId: string;
  chatId: string;
}

function chatIdForContactPhone(phone: string): string {
  const groupJid = groupChatIdFromPhoneKey(phone);
  if (groupJid) return groupJid;
  return toChatId(phone);
}

async function findOrCreateConversationForContact(
  supabase: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
  contactPhone: string,
): Promise<string> {
  const findExisting = async () => {
    const { data, error } = await supabase
      .from('conversations')
      .select('id, status')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as { id: string; status: string | null } | null;
  };

  const existing = await findExisting();
  if (existing) {
    if (existing.status === 'closed') {
      await reopenClosedConversation(supabase, existing);
    }
    return existing.id;
  }

  const { data: created, error: insertErr } = await supabase
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: userId,
      contact_id: contactId,
      status: 'open',
      kind: conversationKindForContactPhone(contactPhone),
    })
    .select('id')
    .single();

  if (insertErr) {
    if (isUniqueViolation(insertErr)) {
      const raced = await findExisting();
      if (raced) {
        if (raced.status === 'closed') {
          await reopenClosedConversation(supabase, raced);
        }
        return raced.id;
      }
    }
    throw new Error(insertErr.message);
  }

  return created.id;
}

async function resolveTarget(
  supabase: SupabaseClient,
  accountId: string,
  userId: string,
  input: ForwardTargetInput,
): Promise<ResolvedTarget> {
  if (input.kind === 'conversation') {
    const { data, error } = await supabase
      .from('conversations')
      .select('id, status, contacts!inner(id, phone, name)')
      .eq('id', input.conversation_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error || !data) {
      throw new Error(t('common.conversationNotFound'));
    }
    const contact = Array.isArray(data.contacts)
      ? data.contacts[0]
      : data.contacts;
    if (!contact?.phone) {
      throw new Error(t('send.contactNotFound'));
    }
    if (data.status === 'closed') {
      await reopenClosedConversation(supabase, {
        id: data.id,
        status: data.status,
      });
    }
    return {
      label: contact.name || contact.phone,
      conversationId: data.id,
      chatId: chatIdForContactPhone(contact.phone),
    };
  }

  if (input.kind === 'contact') {
    const { data: contact, error } = await supabase
      .from('contacts')
      .select('id, phone, name')
      .eq('id', input.contact_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error || !contact?.phone) {
      throw new Error(t('send.contactNotFound'));
    }
    const conversationId = await findOrCreateConversationForContact(
      supabase,
      accountId,
      userId,
      contact.id,
      contact.phone,
    );
    return {
      label: contact.name || contact.phone,
      conversationId,
      chatId: chatIdForContactPhone(contact.phone),
    };
  }

  // kind === 'phone'
  const digits = normalizePhoneTarget(input.phone);
  if (!digits) {
    throw new Error(t('forward.invalidPhone'));
  }

  let contact = await findExistingContact(supabase, accountId, digits);
  if (!contact) {
    const { data: inserted, error: insErr } = await supabase
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: userId,
        phone: digits,
      })
      .select('id, phone, name')
      .single();

    if (insErr) {
      if (isUniqueViolation(insErr)) {
        contact = await findExistingContact(supabase, accountId, digits);
      } else {
        throw new Error(insErr.message);
      }
    } else {
      contact = inserted;
    }
  }

  if (!contact) {
    throw new Error(t('send.contactNotFound'));
  }

  const conversationId = await findOrCreateConversationForContact(
    supabase,
    accountId,
    userId,
    contact.id,
    contact.phone,
  );

  return {
    label: contact.name || contact.phone,
    conversationId,
    chatId: chatIdForContactPhone(contact.phone),
  };
}

/**
 * Tenta encaminhamento nativo pelo WAHA; se a mensagem for muito antiga e não
 * existir mais no store do WAHA, cai para reenvio direto (texto ou mídia pública).
 */
async function deliverForwardToAstra(session: string, msg: SourceMessageRow, to: string) {
  try {
    if (msg.message_id) return await astraSend(session, 'forward', to, { messageId: astraBareMessageId(msg.message_id) });
  } catch (error) {
    if (!(error instanceof AstraCallsError) || ![400, 404].includes(error.status)) throw error;
  }
  if (msg.content_type === 'text' && msg.content_text?.trim()) {
    return astraSend(session, 'text', to, { text: msg.content_text });
  }
  if (msg.media_url && /^https?:\/\//.test(msg.media_url) && ['image', 'video', 'document', 'audio'].includes(msg.content_type)) {
    return astraSend(session, msg.content_type, to, {
      url: msg.media_url,
      ...(msg.content_type === 'audio'
        ? { ptt: true }
        : msg.content_text?.trim()
          ? { caption: msg.content_text }
          : {}),
    });
  }
  throw new Error(t('forward.sendFailed'));
}

async function deliverForwardToWaha(
  msg: SourceMessageRow,
  chatId: string,
): Promise<{ messageId: string }> {
  if (msg.message_id) {
    try {
      return await wahaForwardMessage({
        to: chatId,
        messageId: msg.message_id,
      });
    } catch (nativeErr) {
      // Fallback para texto ou mídia com URL pública (http/https).
      const mediaUrl = msg.media_url?.trim() ?? '';
      const isPublicUrl =
        mediaUrl.startsWith('https://') || mediaUrl.startsWith('http://');

      if (msg.content_type === 'text' && msg.content_text?.trim()) {
        return wahaSendText({ to: chatId, text: msg.content_text.trim() });
      }
      if (
        isPublicUrl &&
        (msg.content_type === 'image' ||
          msg.content_type === 'video' ||
          msg.content_type === 'document' ||
          msg.content_type === 'audio')
      ) {
        return wahaSendMedia({
          to: chatId,
          kind: msg.content_type,
          link: mediaUrl,
          caption: msg.content_text?.trim() || undefined,
        });
      }
      throw nativeErr;
    }
  }

  // Sem message_id do WhatsApp: envia conteúdo local.
  if (msg.content_type === 'text' && msg.content_text?.trim()) {
    return wahaSendText({ to: chatId, text: msg.content_text.trim() });
  }
  const mediaUrl = msg.media_url?.trim() ?? '';
  if (
    (mediaUrl.startsWith('https://') || mediaUrl.startsWith('http://')) &&
    (msg.content_type === 'image' ||
      msg.content_type === 'video' ||
      msg.content_type === 'document' ||
      msg.content_type === 'audio')
  ) {
    return wahaSendMedia({
      to: chatId,
      kind: msg.content_type,
      link: mediaUrl,
      caption: msg.content_text?.trim() || undefined,
    });
  }
  throw new Error(t('forward.unsupportedMessage'));
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    const gateway = await getWhatsAppGateway(accountId);
    if (gateway.kind === 'meta') {
      return NextResponse.json(
        { error: t('forward.wahaOnly') },
        { status: 400 },
      );
    }


    const limit = checkRateLimit(`forward-message:${userId}`, RATE_LIMITS.send);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json().catch(() => null)) as {
      message_ids?: unknown;
      targets?: unknown;
    } | null;

    const rawMessageIds = Array.isArray(body?.message_ids)
      ? [...new Set(body.message_ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
      : [];
    const rawTargets = Array.isArray(body?.targets)
      ? (body.targets as ForwardTargetInput[])
      : [];

    if (rawMessageIds.length === 0) {
      return NextResponse.json(
        { error: t('forward.messagesRequired') },
        { status: 400 },
      );
    }
    if (rawMessageIds.length > MAX_FORWARD_MESSAGES) {
      return NextResponse.json(
        { error: t('forward.tooManyMessages', { max: MAX_FORWARD_MESSAGES }) },
        { status: 400 },
      );
    }
    if (rawTargets.length === 0) {
      return NextResponse.json(
        { error: t('forward.targetsRequired') },
        { status: 400 },
      );
    }
    if (rawTargets.length > MAX_FORWARD_TARGETS) {
      return NextResponse.json(
        { error: t('forward.tooManyTargets', { max: MAX_FORWARD_TARGETS }) },
        { status: 400 },
      );
    }

    // Carrega mensagens de origem e verifica posse pela conta.
    const { data: rows, error: msgErr } = await supabase
      .from('messages')
      .select(
        'id, conversation_id, content_type, content_text, media_url, media_type, message_id, status, deleted_at, created_at, conversations!inner(account_id)',
      )
      .in('id', rawMessageIds);

    if (msgErr) {
      throw new Error(msgErr.message);
    }

    const ownedRows = ((rows as SourceMessageRow[] | null) ?? []).filter((r) => {
      const conv = Array.isArray(r.conversations)
        ? r.conversations[0]
        : r.conversations;
      return conv?.account_id === accountId && canForwardMessage(r);
    });

    if (ownedRows.length === 0) {
      return NextResponse.json(
        { error: t('forward.noForwardableMessages') },
        { status: 400 },
      );
    }

    const orderedMessages = sortMessagesForForward(ownedRows);

    // Resolve cada destino (conversa/grupo, contato ou número novo).
    const resolvedTargets: ResolvedTarget[] = [];
    const failures: Array<{ target: string; error: string }> = [];

    for (const rawTarget of rawTargets) {
      try {
        const resolved = await resolveTarget(
          supabase,
          accountId,
          userId,
          rawTarget,
        );
        // Evita duplicar a mesma conversa se o usuário selecionou o mesmo destino duas vezes.
        if (!resolvedTargets.some((x) => x.conversationId === resolved.conversationId)) {
          resolvedTargets.push(resolved);
        }
      } catch (err) {
        failures.push({
          target:
            rawTarget.kind === 'phone'
              ? rawTarget.phone
              : rawTarget.kind === 'contact'
                ? rawTarget.contact_id
                : rawTarget.conversation_id,
          error: err instanceof Error ? err.message : t('forward.unknownError'),
        });
      }
    }

    if (resolvedTargets.length === 0) {
      return NextResponse.json(
        { error: failures[0]?.error ?? t('forward.noValidTargets'), failures },
        { status: 400 },
      );
    }

    let forwardedCount = 0;
    let succeededTargets = 0;

    for (const target of resolvedTargets) {
      let targetSentAny = false;
      let lastPreview = '';
      let lastTimestamp = '';

      for (const msg of orderedMessages) {
        try {
          const { messageId: newWaId } = gateway.kind === 'astracalls'
            ? await deliverForwardToAstra(gateway.session, msg, target.chatId)
            : await deliverForwardToWaha(msg, target.chatId);
          const now = new Date().toISOString();

          // Grava na conversa de destino com `ignoreDuplicates` para o eco do
          // webhook (`message.any`) não gerar linha duplicada.
          await supabase.from('messages').upsert(
            {
              conversation_id: target.conversationId,
              sender_type: 'agent',
              sender_id: userId,
              content_type: msg.content_type,
              content_text: msg.content_text,
              media_url: msg.media_url,
              media_type: msg.media_type,
              message_id: newWaId,
              status: 'sent',
              is_forwarded: true,
              created_at: now,
            },
            { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
          );

          forwardedCount += 1;
          targetSentAny = true;
          lastPreview = previewTextForForwardedMessage(msg);
          lastTimestamp = now;
        } catch (err) {
          failures.push({
            target: target.label,
            error:
              err instanceof Error ? err.message : t('forward.unknownError'),
          });
        }
      }

      if (targetSentAny) {
        succeededTargets += 1;
        await supabase
          .from('conversations')
          .update({
            last_message_text: lastPreview,
            last_message_at: lastTimestamp,
            last_reply_at: lastTimestamp,
            updated_at: lastTimestamp,
          })
          .eq('id', target.conversationId);
      }
    }

    if (forwardedCount === 0) {
      return NextResponse.json(
        {
          error: failures[0]?.error ?? t('forward.failed'),
          failures,
        },
        { status: 502 },
      );
    }

    return NextResponse.json({
      success: true,
      forwardedCount,
      targetCount: succeededTargets,
      failures,
    });
  } catch (error) {
    console.error('[adapto/messages/forward]', error);
    return toErrorResponse(error);
  }
}
