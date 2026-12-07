import { NextResponse, type NextRequest } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  computeInstagramWindow,
  instagramMessagePreview,
} from '@/adapto/channels/rules';
import {
  ComposioExecutionError,
  ComposioNotConfiguredError,
} from '@/adapto/channels/server/composio';
import {
  sendInstagramAudioDm,
  sendInstagramImageDm,
  sendInstagramTextDm,
} from '@/adapto/channels/server/instagram-adapter';
import {
  adapterContextFromConnection,
  getInstagramConnection,
} from '@/adapto/channels/server/instagram-sync';

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json()) as {
      conversationId?: unknown;
      contentType?: unknown;
      text?: unknown;
      mediaUrl?: unknown;
      mediaType?: unknown;
    };

    const conversationId =
      typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const contentType =
      body.contentType === 'image'
        ? 'image'
        : body.contentType === 'audio'
          ? 'audio'
          : 'text';
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const mediaUrl =
      typeof body.mediaUrl === 'string' ? body.mediaUrl.trim() : '';
    const mediaType =
      typeof body.mediaType === 'string' ? body.mediaType.trim() : null;

    if (!conversationId) {
      return NextResponse.json(
        { error: 'conversationId é obrigatório.' },
        { status: 400 },
      );
    }

    if (contentType === 'text' && !text) {
      return NextResponse.json(
        { error: 'Digite uma mensagem antes de enviar.' },
        { status: 400 },
      );
    }

    if ((contentType === 'image' || contentType === 'audio') && !mediaUrl) {
      return NextResponse.json(
        {
          error:
            contentType === 'audio'
              ? 'URL do áudio é obrigatória.'
              : 'URL da imagem é obrigatória.',
        },
        { status: 400 },
      );
    }

    const { data: conversation, error: convErr } = await ctx.supabase
      .from('adapto_instagram_conversations')
      .select('*')
      .eq('id', conversationId)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (convErr || !conversation) {
      return NextResponse.json(
        { error: 'Conversa do Instagram não encontrada.' },
        { status: 404 },
      );
    }

    const recipientId = String(conversation.participant_ig_id || '');
    if (!recipientId || recipientId.startsWith('thread:')) {
      return NextResponse.json(
        {
          error:
            'ID do destinatário no Instagram ainda não identificado. Sincronize a conversa novamente.',
        },
        { status: 400 },
      );
    }

    const windowState = computeInstagramWindow(conversation.last_inbound_at);
    if (!windowState.canReply) {
      return NextResponse.json(
        {
          error:
            'A janela de 24 horas da Meta para responder esta DM expirou. Aguarde uma nova mensagem do cliente.',
          code: 'INSTAGRAM_WINDOW_EXPIRED',
        },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const connection = await getInstagramConnection(admin, ctx.accountId);
    if (!connection || connection.status !== 'connected') {
      return NextResponse.json(
        { error: 'Instagram não está conectado nesta conta.' },
        { status: 400 },
      );
    }

    const adapterCtx = adapterContextFromConnection(connection);
    const { data: profile } = await ctx.supabase
      .from('profiles')
      .select('full_name')
      .eq('user_id', ctx.userId)
      .maybeSingle();

    const senderName =
      typeof profile?.full_name === 'string' && profile.full_name.trim()
        ? profile.full_name.trim()
        : null;

    let externalMessageId: string | null = null;
    if (contentType === 'image') {
      const res = await sendInstagramImageDm(adapterCtx, {
        recipientId,
        imageUrl: mediaUrl,
      });
      externalMessageId = res.externalMessageId;
    } else if (contentType === 'audio') {
      const res = await sendInstagramAudioDm(adapterCtx, {
        recipientId,
        audioUrl: mediaUrl,
      });
      externalMessageId = res.externalMessageId;
    } else {
      const res = await sendInstagramTextDm(adapterCtx, {
        recipientId,
        text,
      });
      externalMessageId = res.externalMessageId;
    }

    const nowIso = new Date().toISOString();
    const { data: message, error: insertErr } = await ctx.supabase
      .from('adapto_instagram_messages')
      .insert({
        account_id: ctx.accountId,
        conversation_id: conversationId,
        external_message_id: externalMessageId,
        sender_type: 'agent',
        sender_id: ctx.userId,
        sender_name: senderName,
        content_type: contentType,
        content_text: contentType === 'text' ? text : text || null,
        media_url:
          contentType === 'image' || contentType === 'audio' ? mediaUrl : null,
        media_type:
          contentType === 'image'
            ? mediaType || 'image/jpeg'
            : contentType === 'audio'
              ? mediaType || 'audio/mp4'
              : null,
        status: 'sent',
        sent_at: nowIso,
      })
      .select('*')
      .single();

    if (insertErr) {
      console.error(
        '[instagram/send] mensagem enviada mas falhou ao persistir:',
        insertErr.message,
      );
      return NextResponse.json(
        {
          error:
            'Mensagem enviada no Instagram, mas houve erro ao salvar localmente.',
        },
        { status: 500 },
      );
    }

    await ctx.supabase
      .from('adapto_instagram_conversations')
      .update({
        last_message_text: instagramMessagePreview(
          contentType,
          contentType === 'text' ? text : text || null,
        ),
        last_message_at: nowIso,
        last_reply_at: nowIso,
        unread_count: 0,
      })
      .eq('id', conversationId)
      .eq('account_id', ctx.accountId);

    return NextResponse.json({ message });
  } catch (err) {
    if (
      err instanceof ComposioNotConfiguredError ||
      err instanceof ComposioExecutionError
    ) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return toErrorResponse(err);
  }
}
