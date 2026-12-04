// ============================================================
// Reenvio de uma mensagem que falhou (texto ou mídia).
//
// O problema real: uma mensagem que não sai fica com status 'failed'.
// Para texto, basta guardar o texto e a citação. Para mídia (imagem,
// vídeo, áudio, documento), o arquivo já foi enviado ao bucket `chat-media`,
// então basta preservar `media_url` + legenda para reenviar sem obrigar o
// atendente a anexar o arquivo de novo.
//
// Este módulo é puro para poder testar a decisão sem rede:
//
//   - mensagem que falhou pode ser reenviada; qualquer outro status não;
//   - texto vazio não é reenviável;
//   - mídia só é reenviável quando `media_url` aponta para um arquivo válido
//     no Storage (não vazio e não proxy de entrada `/api/whatsapp/media/...`).
// ============================================================

import type { Message } from '@/types';

export type RetryableMediaKind = 'image' | 'video' | 'audio' | 'document';
export type RetryableKind = 'text' | RetryableMediaKind;

const RETRYABLE_MEDIA_KINDS = new Set<string>(['image', 'video', 'audio', 'document']);

/** O mínimo para reenviar, guardado quando o envio falha. */
export interface FailedDraft {
  /** `message.id` da bolha que falhou (pode ser temporária ou persistida no banco). */
  tempId: string;
  /** Tipo do conteúdo a reenviar. */
  kind: RetryableKind;
  /** Texto original ou legenda/nome do arquivo. */
  text: string;
  /** URL pública no Storage quando `kind` é mídia. */
  mediaUrl?: string;
  /** Mensagem citada, quando era uma resposta. */
  replyToId?: string;
}

function isUsableOutboundMediaUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/whatsapp/media/')) return false;
  return true;
}

/** Uma mensagem nesta bolha pode ser reenviada? */
export function canRetry(
  message: Pick<Message, 'status' | 'content_type' | 'content_text'> & {
    media_url?: string | null;
  },
): boolean {
  if (message.status !== 'failed') return false;

  if (message.content_type === 'text') {
    return typeof message.content_text === 'string' && message.content_text.trim().length > 0;
  }

  if (RETRYABLE_MEDIA_KINDS.has(message.content_type)) {
    return isUsableOutboundMediaUrl(message.media_url);
  }

  return false;
}

/**
 * Rascunho a partir de uma bolha que falhou.
 *
 * Devolve `null` quando não há o que reenviar — o chamador usa isso para não
 * exibir o botão.
 */
export function failedDraftFrom(message: Message): FailedDraft | null {
  if (!canRetry(message)) return null;

  if (message.content_type === 'text') {
    return {
      tempId: message.id,
      kind: 'text',
      text: message.content_text ?? '',
      replyToId: message.reply_to_message_id ?? undefined,
    };
  }

  return {
    tempId: message.id,
    kind: message.content_type as RetryableMediaKind,
    text: message.content_text ?? '',
    mediaUrl: message.media_url?.trim() || undefined,
    replyToId: message.reply_to_message_id ?? undefined,
  };
}

/**
 * Deve pedir confirmação antes de reenviar?
 *
 * Reenviar manda de novo para o CLIENTE. Se o envio anterior chegou mas o
 * status ficou dessincronizado, uma segunda tentativa duplica a mensagem do
 * outro lado — e não há como apagar. Depois de um tempo razoável, a chance
 * de isso ter acontecido cresce, então pedimos confirmação.
 *
 * Dentro da janela, o botão é direto: o caso comum é o envio que falhou de
 * verdade (timeout, rede), e uma confirmação a cada tentativa só atrapalha.
 */
export const RETRY_CONFIRM_AFTER_MS = 60_000;

export function retryNeedsConfirm(
  message: Pick<Message, 'created_at'>,
  now: number = Date.now()
): boolean {
  const created = new Date(message.created_at).getTime();
  if (!Number.isFinite(created)) return true;
  return now - created > RETRY_CONFIRM_AFTER_MS;
}
