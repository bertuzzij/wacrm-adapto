import type { Conversation } from "@/types";

/**
 * Resolve um pedido de deep-link `/inbox?c=<id>` contra a lista de
 * conversas já carregada.
 *
 * Existe como função pura porque o inbox precisa dela em dois momentos
 * distintos: quando a lista chega do banco, e quando a URL muda com a
 * lista já em memória (chegar de `/calls`, do pop-up de chamada ou de
 * qualquer `router.push("/inbox?c=…")` estando já no inbox). Sem o
 * segundo caminho o link parece morto — a URL muda, a tela não.
 */
export interface DeepLinkResolution {
  /** Índice da conversa que deve ser aberta, ou -1 se não vale mexer. */
  index: number;
  /** A conversa correspondente, quando há. */
  conversation: Conversation | null;
}

/**
 * @param params.conversations Lista carregada (na ordem de exibição).
 * @param params.deepLinkConvId Valor de `?c=` — `null` quando ausente.
 * @param params.activeConversationId Conversa já aberta, se houver.
 * @param params.alreadyHandledId Último valor de `?c=` já resolvido.
 */
export function resolveDeepLinkConversation(params: {
  conversations: Conversation[];
  deepLinkConvId: string | null | undefined;
  activeConversationId?: string | null;
  alreadyHandledId?: string | null;
}): DeepLinkResolution {
  const { conversations, deepLinkConvId, activeConversationId, alreadyHandledId } =
    params;
  const none: DeepLinkResolution = { index: -1, conversation: null };

  if (!deepLinkConvId) return none;
  // Já resolvido para este mesmo valor de URL: um refresh da lista não
  // pode arrastar o usuário de volta para a conversa do link depois que
  // ele clicou em outra.
  if (alreadyHandledId === deepLinkConvId) return none;
  // O link aponta para a conversa que já está aberta — reaplicar zeraria
  // as mensagens que o MessageThread acabou de buscar (a thread só
  // refaz o fetch quando o id muda).
  if (activeConversationId && activeConversationId === deepLinkConvId) return none;

  const index = conversations.findIndex((c) => c.id === deepLinkConvId);
  if (index === -1) return none;

  return { index, conversation: conversations[index] };
}
