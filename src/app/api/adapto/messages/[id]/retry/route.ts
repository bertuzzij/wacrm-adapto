// ============================================================
// POST /api/adapto/messages/[id]/retry
//
// Reenvia uma mensagem persistida que está com `status = 'failed'`
// (texto, imagem, vídeo, áudio, documento ou template), usando o mesmo
// núcleo `sendMessageToConversation`. Em caso de sucesso, remove a linha
// antiga com falha para não duplicar a bolha vermelha na conversa nem
// manter o item pendente na Central de Erros.
// ============================================================

import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  SendMessageError,
  sendMessageToConversation,
} from '@/lib/whatsapp/send-message'

const RETRYABLE_MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document'])

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('agent')
    const limit = checkRateLimit(`send:${ctx.userId}`, RATE_LIMITS.send)
    if (!limit.success) {
      return rateLimitResponse(limit)
    }

    const { id } = await context.params

    const { data: row, error: fetchError } = await ctx.supabase
      .from('messages')
      .select(
        'id, conversation_id, status, content_type, content_text, media_url, template_name, reply_to_message_id, conversations!inner(account_id)',
      )
      .eq('id', id)
      .maybeSingle()

    if (fetchError || !row) {
      return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 })
    }

    const conv = Array.isArray(row.conversations)
      ? row.conversations[0]
      : row.conversations
    if ((conv as { account_id?: string } | null)?.account_id !== ctx.accountId) {
      return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 })
    }

    if (row.status !== 'failed') {
      return NextResponse.json(
        { error: 'Apenas mensagens com status de falha podem ser reenviadas.' },
        { status: 400 },
      )
    }

    const contentType = String(row.content_type ?? '')
    const mediaUrl = typeof row.media_url === 'string' ? row.media_url.trim() : ''
    const contentText = typeof row.content_text === 'string' ? row.content_text : ''
    const templateName = typeof row.template_name === 'string' ? row.template_name.trim() : ''

    let sendParams: Parameters<typeof sendMessageToConversation>[2]

    if (contentType === 'text') {
      if (!contentText.trim()) {
        return NextResponse.json(
          { error: 'Mensagem de texto vazia não pode ser reenviada.' },
          { status: 400 },
        )
      }
      sendParams = {
        conversationId: row.conversation_id as string,
        messageType: 'text',
        contentText,
        replyToMessageId: (row.reply_to_message_id as string | null) ?? undefined,
        senderId: ctx.userId,
      }
    } else if (RETRYABLE_MEDIA_TYPES.has(contentType)) {
      if (!mediaUrl || mediaUrl.startsWith('/api/whatsapp/media/')) {
        return NextResponse.json(
          { error: 'O arquivo desta mídia não está mais disponível para reenvio.' },
          { status: 400 },
        )
      }
      sendParams = {
        conversationId: row.conversation_id as string,
        messageType: contentType as 'image' | 'video' | 'audio' | 'document',
        mediaUrl,
        contentText: contentText || undefined,
        filename: contentType === 'document' ? contentText || undefined : undefined,
        replyToMessageId: (row.reply_to_message_id as string | null) ?? undefined,
        senderId: ctx.userId,
      }
    } else if (contentType === 'template' && templateName) {
      sendParams = {
        conversationId: row.conversation_id as string,
        messageType: 'template',
        templateName,
        senderId: ctx.userId,
      }
    } else {
      return NextResponse.json(
        { error: `Tipo de mensagem "${contentType}" não suporta reenvio automático.` },
        { status: 400 },
      )
    }

    try {
      const result = await sendMessageToConversation(ctx.supabase, ctx.accountId, sendParams)

      // Remove a linha antiga marcada como `failed` para limpar a conversa e
      // a aba "Falhas de envio" na Central de Erros. Best-effort: o reenvio já
      // saiu com sucesso.
      const { error: deleteErr } = await ctx.supabase
        .from('messages')
        .delete()
        .eq('id', row.id as string)
        .eq('status', 'failed')
      if (deleteErr) {
        console.warn('[messages/retry] failed to remove superseded failed row:', deleteErr.message)
      }

      return NextResponse.json({
        ok: true,
        message_id: result.messageId,
        whatsapp_message_id: result.whatsappMessageId,
        deleted_failed_id: row.id,
      })
    } catch (err) {
      if (err instanceof SendMessageError) {
        return NextResponse.json(
          { ok: false, error: err.message },
          { status: err.status },
        )
      }
      throw err
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
