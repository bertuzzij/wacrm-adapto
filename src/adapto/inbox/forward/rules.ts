/**
 * Regras puras para seleção e encaminhamento de mensagens (espelhando o WhatsApp).
 *
 * Sem I/O nem dependências de React/Supabase — 100% testável offline.
 */

/** Limite de destinos simultâneos por encaminhamento (mesmo limite do WhatsApp). */
export const MAX_FORWARD_TARGETS = 5;

/** Limite de mensagens selecionadas em um único encaminhamento. */
export const MAX_FORWARD_MESSAGES = 20;

export interface ForwardableMessageShape {
  id: string;
  content_type: string;
  content_text?: string | null;
  media_url?: string | null;
  message_id?: string | null;
  status?: string | null;
  deleted_at?: string | null;
  created_at: string;
}

/**
 * True quando a mensagem pode ser selecionada e encaminhada.
 *
 * - Mensagens apagadas, em envio ou que falharam não podem ser encaminhadas.
 * - Precisa ter `message_id` no WhatsApp (encaminhamento nativo via WAHA) OU
 *   conteúdo local encaminhável (`content_text` ou `media_url`).
 */
export function canForwardMessage(message: ForwardableMessageShape): boolean {
  if (message.deleted_at || message.content_type === 'deleted') return false;
  if (message.status === 'sending' || message.status === 'failed') return false;
  if (message.message_id?.trim()) return true;
  if (message.content_text?.trim()) return true;
  if (message.media_url?.trim()) return true;
  return false;
}

/**
 * Ordena mensagens selecionadas em ordem cronológica crescente (`created_at`),
 * preservando a ordem real da conversa independente de qual checkbox foi clicado primeiro.
 */
export function sortMessagesForForward<T extends { created_at: string; id: string }>(
  messages: readonly T[],
): T[] {
  return [...messages].sort((a, b) => {
    const ta = Date.parse(a.created_at);
    const tb = Date.parse(b.created_at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * Extrai dígitos válidos de um telefone digitado livremente na busca.
 *
 * Exige pelo menos 10 dígitos (DDD + número) e no máximo 15 (padrão E.164),
 * e recusa entradas que contenham letras (nomes de contato/grupo).
 */
export function normalizePhoneTarget(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  // Se tiver letras, o usuário está buscando por nome, não digitando telefone.
  if (/[a-zA-ZÀ-ÿ]/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

/**
 * Texto de resumo salvo em `conversations.last_message_text` após encaminhar.
 */
export function previewTextForForwardedMessage(message: {
  content_type: string;
  content_text?: string | null;
}): string {
  const text = message.content_text?.trim();
  if (text) return text;
  switch (message.content_type) {
    case 'image':
      return '[Imagem]';
    case 'video':
      return '[Vídeo]';
    case 'audio':
      return '[Áudio]';
    case 'document':
      return '[Documento]';
    case 'location':
      return '[Localização]';
    default:
      return '[Mensagem encaminhada]';
  }
}
