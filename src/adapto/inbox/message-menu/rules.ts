/**
 * Regras puras para o menu de ações de uma mensagem no inbox.
 *
 * Sem I/O nem dependências de React — 100% testável offline.
 */

import { canEditMessage } from '@/adapto/inbox/edit-message';
import { canForwardMessage } from '@/adapto/inbox/forward/rules';
import type { Message } from '@/types';

export interface MessageActionCapabilities {
  canReact: boolean;
  canReply: boolean;
  canCopy: boolean;
  canForward: boolean;
  canCreateTask: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export interface MessageActionAvailabilityInput {
  message: Pick<
    Message,
    | 'id'
    | 'sender_type'
    | 'content_type'
    | 'content_text'
    | 'message_id'
    | 'status'
    | 'deleted_at'
    | 'created_at'
    | 'media_url'
  >;
  hasEditHandler: boolean;
  hasForwardHandler: boolean;
  hasCreateTaskHandler?: boolean;
  nowMs?: number;
}

/**
 * Calcula quais ações devem aparecer no menu da mensagem.
 *
 * Regras:
 *  - Mensagem apagada não oferece ações (nem copiar/responder/reagir).
 *  - Copiar só aparece quando há texto real em `content_text`.
 *  - Encaminhar delega para `canForwardMessage`.
 *  - Editar delega para `canEditMessage` (própria, texto, enviada, <= 15 min).
 *  - Apagar: apenas mensagem própria (`agent` ou `bot`) já enviada (com `message_id`).
 */
export function getAvailableMessageActions({
  message,
  hasEditHandler,
  hasForwardHandler,
  hasCreateTaskHandler = false,
  nowMs = Date.now(),
}: MessageActionAvailabilityInput): MessageActionCapabilities {
  const isDeleted =
    Boolean(message.deleted_at) || message.content_type === 'deleted';
  if (isDeleted) {
    return {
      canReact: false,
      canReply: false,
      canCopy: false,
      canForward: false,
      canCreateTask: false,
      canEdit: false,
      canDelete: false,
    };
  }

  const isAgent =
    message.sender_type === 'agent' || message.sender_type === 'bot';
  const hasText =
    typeof message.content_text === 'string' &&
    message.content_text.trim().length > 0;

  return {
    canReact: true,
    canReply: true,
    canCopy: hasText,
    canForward:
      hasForwardHandler &&
      canForwardMessage({ ...message, id: message.id ?? '' }),
    canCreateTask: hasCreateTaskHandler && Boolean(message.id),
    canEdit: hasEditHandler && canEditMessage(message, nowMs),
    canDelete: isAgent && Boolean(message.message_id),
  };
}

/** True quando ao menos uma ação está disponível para exibir o gatilho do menu. */
export function hasAnyMessageAction(caps: MessageActionCapabilities): boolean {
  return (
    caps.canReact ||
    caps.canReply ||
    caps.canCopy ||
    caps.canForward ||
    caps.canCreateTask ||
    caps.canEdit ||
    caps.canDelete
  );
}
