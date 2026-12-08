import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  wahaDeleteMessage,
  wahaEditMessage,
} from '@/lib/whatsapp/waha';
import { astraBareMessageId, astraRecipient, astraRequest, astraSessionPath } from '@/adapto/whatsapp-gateways/astracalls';
import { getWhatsAppGateway } from '@/adapto/whatsapp-gateways/server';
import { resolveContactSendTarget } from '@/lib/whatsapp/wa-identity';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  EDIT_MESSAGE_MAX_LENGTH,
  editMessageRejectReason,
} from '@/adapto/inbox/edit-message';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

async function getAstraMessageTarget(db: SupabaseClient, accountId: string, conversationId: string) {
  const { data, error } = await db.from('conversations').select('contact:contacts(phone, wa_user_id)')
    .eq('account_id', accountId).eq('id', conversationId).single();
  if (error) throw new Error(t('common.conversationNotFound'));
  const contact = Array.isArray(data.contact) ? data.contact[0] : data.contact;
  const target = contact ? resolveContactSendTarget(contact) : null;
  if (!target) throw new Error(t('send.contactNotFound'));
  return astraRecipient(target.target);
}

/**
 * DELETE /api/whatsapp/message
 *
 * Body: { message_id: <internal UUID> }
 *
 * Apaga a mensagem do WhatsApp (para todos os participantes) e marca a
 * linha no banco como apagada — o texto some da bolha, que passa a exibir
 * o rótulo "mensagem apagada".
 *
 * Regras do WhatsApp, aplicadas aqui:
 *   - só mensagens do PRÓPRIO número podem ser apagadas
 *     (`sender_type = 'agent' | 'bot'`);
 *   - a mensagem precisa já ter sido enviada (tem `message_id` da Meta/WAHA).
 *
 * Só existe em modo WAHA: a rota Meta Cloud API não expõe delete nesta
 * integração (o upstream só implementa reação/envio).
 */
export async function DELETE(request: Request) {
  try {
    const { supabase, userId, accountId } = await requireRole('agent');
    const gateway = await getWhatsAppGateway(accountId);
    if (gateway.kind === 'meta') {
      return NextResponse.json(
        { error: t('delete.wahaOnly') },
        { status: 400 },
      );
    }

    const limit = checkRateLimit(`delete-message:${userId}`, RATE_LIMITS.react);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json()) as { message_id?: string };
    const { message_id } = body;

    if (!message_id) {
      return NextResponse.json(
        { error: t('delete.idRequired') },
        { status: 400 },
      );
    }

    // Mensagem + conversa, com verificação de posse (a conta manda).
    const { data: target, error: msgError } = await supabase
      .from('messages')
      .select('id, message_id, sender_type, conversation_id')
      .eq('id', message_id)
      .maybeSingle();

    if (msgError || !target) {
      return NextResponse.json(
        { error: t('delete.messageNotFound') },
        { status: 404 },
      );
    }

    // Só a própria mensagem do atendente/bot. Mensagem de cliente não é
    // apagável pelo WhatsApp de quem atende.
    if (target.sender_type === 'customer') {
      return NextResponse.json(
        { error: t('delete.customerMessage') },
        { status: 403 },
      );
    }

    if (!target.message_id) {
      return NextResponse.json(
        { error: t('delete.notSent') },
        { status: 400 },
      );
    }

    // Apaga no WhatsApp primeiro: se falhar aí, o banco fica intacto e o
    // usuário pode tentar de novo. O contrário deixaria uma "mensagem
    // apagada" no CRM que ainda existe no celular do cliente.
    try {
      if (gateway.kind === 'astracalls') {
        const to = await getAstraMessageTarget(supabase, accountId, target.conversation_id);
        await astraRequest('DELETE', `${astraSessionPath(gateway.session)}/messages`, {
          to, messageId: astraBareMessageId(target.message_id), fromMe: true,
        });
      } else {
        const fallbackChat = target.message_id.includes('_')
          ? undefined
          : await getAstraMessageTarget(supabase, accountId, target.conversation_id).catch(() => undefined);
        await wahaDeleteMessage({
          messageId: target.message_id,
          chatId: fallbackChat?.replace(/@s\.whatsapp\.net$/, '@c.us'),
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t('delete.unknownWahaError');
      console.error('[whatsapp/delete] WAHA failed:', message);
      return NextResponse.json(
        { error: t('delete.wahaError', { message }) },
        { status: 502 },
      );
    }

    // Marca no banco. O registro fica (histórico de que houve mensagem e
    // quando), e a UI mostra o rótulo em vez do texto.
    const now = new Date().toISOString();
    const { error: updError } = await supabase
      .from('messages')
      .update({
        content_text: null,
        content_type: 'deleted',
        deleted_at: now,
      })
      .eq('id', target.id);

    if (updError) {
      console.error('[whatsapp/delete] DB update failed:', updError.message);
      return NextResponse.json(
        { error: t('delete.dbFailed') },
        { status: 500 },
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error in WhatsApp message DELETE:', error);
    return toErrorResponse(error);
  }
}

/**
 * PATCH /api/whatsapp/message
 *
 * Body: { message_id: <internal UUID>, text: <new text> }
 *
 * Edita uma mensagem de texto já enviada no WhatsApp (via WAHA) e atualiza
 * o texto + `edited_at` no banco — refletindo em tempo real via Realtime.
 *
 * Regras do próprio WhatsApp:
 *   - apenas mensagens próprias (`sender_type = 'agent' | 'bot'`);
 *   - já enviadas (tem `message_id` e não está em `sending` / `failed`);
 *   - tipo `text` e não apagada;
 *   - dentro da janela de 15 minutos após o envio.
 */
export async function PATCH(request: Request) {
  try {
    const { supabase, userId, accountId } = await requireRole('agent');
    const gateway = await getWhatsAppGateway(accountId);
    if (gateway.kind === 'meta') {
      return NextResponse.json(
        { error: t('edit.wahaOnly') },
        { status: 400 },
      );
    }

    const limit = checkRateLimit(`edit-message:${userId}`, RATE_LIMITS.react);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json()) as {
      message_id?: string;
      text?: string;
    };
    const messageId = body.message_id?.trim();
    const newText = typeof body.text === 'string' ? body.text.trim() : '';

    if (!messageId) {
      return NextResponse.json(
        { error: t('edit.idRequired') },
        { status: 400 },
      );
    }

    if (!newText) {
      return NextResponse.json(
        { error: t('edit.textRequired') },
        { status: 400 },
      );
    }

    if (newText.length > EDIT_MESSAGE_MAX_LENGTH) {
      return NextResponse.json(
        { error: t('edit.textTooLong', { max: EDIT_MESSAGE_MAX_LENGTH }) },
        { status: 400 },
      );
    }

    const { data: target, error: msgError } = await supabase
      .from('messages')
      .select(
        'id, message_id, sender_type, content_type, content_text, status, deleted_at, created_at, conversation_id',
      )
      .eq('id', messageId)
      .maybeSingle();

    if (msgError || !target) {
      return NextResponse.json(
        { error: t('edit.messageNotFound') },
        { status: 404 },
      );
    }

    const reason = editMessageRejectReason(target);
    if (reason) {
      const map = {
        customer: { status: 403, key: 'edit.customerMessage' },
        not_sent: { status: 400, key: 'edit.notSent' },
        deleted: { status: 400, key: 'edit.deletedMessage' },
        unsupported_type: { status: 400, key: 'edit.unsupportedType' },
        window_expired: { status: 400, key: 'edit.windowExpired' },
      } as const;
      const err = map[reason];
      return NextResponse.json({ error: t(err.key) }, { status: err.status });
    }

    if (newText === (target.content_text ?? '').trim()) {
      return NextResponse.json({
        success: true,
        unchanged: true,
        content_text: target.content_text,
      });
    }

    // Edita no WhatsApp primeiro: se o WAHA recusar, o banco permanece intacto.
    try {
      if (gateway.kind === 'astracalls') {
        const to = await getAstraMessageTarget(supabase, accountId, target.conversation_id);
        await astraRequest('PUT', `${astraSessionPath(gateway.session)}/messages/edit`, {
          to, messageId: astraBareMessageId(target.message_id!), text: newText,
        });
      } else {
        const fallbackChat = target.message_id!.includes('_')
          ? undefined
          : await getAstraMessageTarget(supabase, accountId, target.conversation_id).catch(() => undefined);
        await wahaEditMessage({
          messageId: target.message_id!,
          text: newText,
          chatId: fallbackChat?.replace(/@s\.whatsapp\.net$/, '@c.us'),
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t('edit.unknownWahaError');
      console.error('[whatsapp/edit] WAHA failed:', message);
      return NextResponse.json(
        { error: t('edit.wahaError', { message }) },
        { status: 502 },
      );
    }

    const now = new Date().toISOString();
    const { error: updError } = await supabase
      .from('messages')
      .update({
        content_text: newText,
        edited_at: now,
      })
      .eq('id', target.id);

    if (updError) {
      console.error('[whatsapp/edit] DB update failed:', updError.message);
      return NextResponse.json(
        { error: t('edit.dbFailed') },
        { status: 500 },
      );
    }

    // Se a mensagem editada for a última da conversa, atualiza o preview na lista.
    const { data: latest } = await supabase
      .from('messages')
      .select('id')
      .eq('conversation_id', target.conversation_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latest?.id === target.id) {
      await supabase
        .from('conversations')
        .update({ last_message_text: newText })
        .eq('id', target.conversation_id);
    }

    return NextResponse.json({
      success: true,
      content_text: newText,
      edited_at: now,
    });
  } catch (error) {
    console.error('Error in WhatsApp message PATCH:', error);
    return toErrorResponse(error);
  }
}
