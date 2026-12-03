/**
 * Regras puras para edição de mensagens enviadas (espelhando o WhatsApp).
 *
 * Sem I/O nem dependências de React/Supabase — 100% testável offline.
 */

import { stanzaMessageId } from '@/adapto/whatsapp-groups/message-key';

/** Janela oficial do WhatsApp para editar uma mensagem enviada: 15 minutos. */
export const WHATSAPP_EDIT_WINDOW_MS = 15 * 60 * 1000;

/** Limite prático de tamanho de texto de uma mensagem editada. */
export const EDIT_MESSAGE_MAX_LENGTH = 4096;

export interface EditableMessageShape {
  sender_type: string;
  content_type: string;
  content_text?: string | null;
  message_id?: string | null;
  status?: string | null;
  deleted_at?: string | null;
  created_at: string;
}

export type EditRejectReason =
  | 'customer'
  | 'not_sent'
  | 'deleted'
  | 'unsupported_type'
  | 'window_expired';

/**
 * Explica por que uma mensagem NÃO pode ser editada, ou devolve `null`
 * quando a edição é permitida.
 *
 * Regras do próprio WhatsApp:
 *   1. Apenas mensagens do próprio número (`agent` ou `bot`).
 *   2. A mensagem precisa já ter sido enviada (tem `message_id` e não está
 *      em `sending` ou `failed`).
 *   3. Não pode estar apagada.
 *   4. Apenas mensagens de texto (áudio, localização, template e mídia
 *      ficam fora para manter consistência com o que o GOWS aceita).
 *   5. Dentro da janela de 15 minutos a partir de `created_at`.
 */
export function editMessageRejectReason(
  message: EditableMessageShape,
  nowMs: number = Date.now(),
): EditRejectReason | null {
  if (message.sender_type !== 'agent' && message.sender_type !== 'bot') {
    return 'customer';
  }
  if (message.deleted_at || message.content_type === 'deleted') {
    return 'deleted';
  }
  if (
    !message.message_id ||
    message.status === 'sending' ||
    message.status === 'failed'
  ) {
    return 'not_sent';
  }
  if (message.content_type !== 'text') {
    return 'unsupported_type';
  }
  const createdMs = Date.parse(message.created_at);
  if (!Number.isFinite(createdMs)) {
    return 'window_expired';
  }
  if (nowMs - createdMs > WHATSAPP_EDIT_WINDOW_MS) {
    return 'window_expired';
  }
  return null;
}

/** True quando a mensagem atende todas as regras do WhatsApp para edição. */
export function canEditMessage(
  message: EditableMessageShape,
  nowMs: number = Date.now(),
): boolean {
  return editMessageRejectReason(message, nowMs) === null;
}

export interface WahaEditPayload {
  id?: string;
  editedMessageId?: string;
  body?: string;
  fromMe?: boolean;
  from?: string;
  to?: string;
  timestamp?: number;
}

export interface ParsedWahaEditEvent {
  /** Candidatos de `messages.message_id` (exatos) a procurar no banco. */
  candidateMessageIds: string[];
  /** Stanza puro (ex.: `3EB0...`) para fallback quando o chatId divergir (LID vs c.us). */
  stanzaId: string | null;
  /** Novo texto já limpo. */
  newText: string;
  /** Timestamp ISO da edição. */
  editedAt: string;
}

/**
 * Extrai alvo e novo texto de um evento `message.edited` do WAHA.
 *
 * O WAHA envia `editedMessageId` como stanza puro (`3EB0...`) na maioria dos
 * motores (incluindo GOWS), enquanto `payload.id` carrega `<fromMe>_<chatId>_<actionId>[_<participant>]`.
 * Combinando o prefixo `<fromMe>_<chatId>_` com `editedMessageId`, reconstruímos
 * o `message_id` exato gravado no banco.
 */
export function parseWahaEditEvent(
  payload: WahaEditPayload | undefined | null,
): ParsedWahaEditEvent | null {
  if (!payload) return null;

  const newText = typeof payload.body === 'string' ? payload.body.trim() : '';
  if (!newText) return null;

  const rawEditedId =
    typeof payload.editedMessageId === 'string'
      ? payload.editedMessageId.trim()
      : '';
  if (!rawEditedId) return null;

  const candidates = new Set<string>();
  let stanzaId: string | null = null;

  if (rawEditedId.includes('_')) {
    // Já veio serializado (`true_5511...@c.us_3EB0...`).
    const normalized = stanzaMessageId(rawEditedId);
    candidates.add(normalized);
    candidates.add(rawEditedId);
    const parts = normalized.split('_');
    if (parts.length >= 3 && parts[2]) {
      stanzaId = parts[2];
    }
  } else {
    stanzaId = rawEditedId;
    // Tenta reconstruir `<fromMe>_<chatId>_<stanza>` a partir de `payload.id`.
    const actionParts = (payload.id ?? '').trim().split('_');
    if (actionParts.length >= 2 && actionParts[0] && actionParts[1]) {
      const reconstructed = stanzaMessageId(
        `${actionParts[0]}_${actionParts[1]}_${rawEditedId}`,
      );
      candidates.add(reconstructed);
    }
    // Caso `payload.id` não tenha prefixo útil, tenta com `fromMe` + `from`/`to`.
    const chatId = payload.fromMe ? (payload.to ?? payload.from) : payload.from;
    if (typeof payload.fromMe === 'boolean' && chatId) {
      const reconstructed = stanzaMessageId(
        `${payload.fromMe ? 'true' : 'false'}_${chatId}_${rawEditedId}`,
      );
      candidates.add(reconstructed);
    }
  }

  const tsMs =
    typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
      ? payload.timestamp > 1e12
        ? payload.timestamp
        : payload.timestamp * 1000
      : Date.now();

  return {
    candidateMessageIds: [...candidates],
    stanzaId,
    newText,
    editedAt: new Date(tsMs).toISOString(),
  };
}
