import { describe, expect, it } from "vitest";
import { resolveDeepLinkConversation } from "./deep-link";
import type { Conversation } from "@/types";

function conversation(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id,
    account_id: "acc-1",
    contact_id: `contact-${id}`,
    status: "open",
    unread_count: 0,
    ...overrides,
  } as Conversation;
}

const list = [conversation("conv-a"), conversation("conv-b"), conversation("conv-c")];

describe("resolveDeepLinkConversation", () => {
  it("finds the conversation for the id in the URL", () => {
    const result = resolveDeepLinkConversation({
      conversations: list,
      deepLinkConvId: "conv-b",
    });

    expect(result.index).toBe(1);
    expect(result.conversation?.id).toBe("conv-b");
  });

  // O bug que motivou este módulo: chegar em /inbox?c=<id> com a inbox
  // já montada (vindo da página de ligações ou do pop-up de chamada)
  // mudava a URL e não abria nada, porque a lista só era buscada no
  // mount. A resolução precisa funcionar com a lista em memória.
  it("resolves against an already-loaded list whose order differs from the URL", () => {
    const shuffled = [conversation("conv-c"), conversation("conv-a"), conversation("conv-b")];
    const result = resolveDeepLinkConversation({
      conversations: shuffled,
      deepLinkConvId: "conv-a",
    });

    expect(result.index).toBe(1);
    expect(result.conversation?.id).toBe("conv-a");
  });

  it("does nothing without a deep-link id", () => {
    for (const id of [null, undefined, ""]) {
      const result = resolveDeepLinkConversation({
        conversations: list,
        deepLinkConvId: id,
      });
      expect(result).toEqual({ index: -1, conversation: null });
    }
  });

  it("does nothing when the id is not in the loaded list", () => {
    // A conversa pode ter sido apagada, ou a lista pode ser de outra
    // conta — nunca abrir uma thread errada por aproximação.
    const result = resolveDeepLinkConversation({
      conversations: list,
      deepLinkConvId: "conv-unknown",
    });
    expect(result).toEqual({ index: -1, conversation: null });
  });

  it("does nothing on an empty list", () => {
    const result = resolveDeepLinkConversation({
      conversations: [],
      deepLinkConvId: "conv-a",
    });
    expect(result).toEqual({ index: -1, conversation: null });
  });

  // Um refresh da lista (realtime, reconexão, foco da aba) não pode
  // arrastar o usuário de volta para a conversa do link depois que ele
  // clicou em outra.
  it("does not re-apply an id that was already handled", () => {
    const result = resolveDeepLinkConversation({
      conversations: list,
      deepLinkConvId: "conv-a",
      activeConversationId: "conv-c",
      alreadyHandledId: "conv-a",
    });
    expect(result).toEqual({ index: -1, conversation: null });
  });

  // Reaplicar a conversa já aberta zeraria `messages` e a thread não
  // refaz o fetch porque o id não mudou — a tela ficaria em "Nenhuma
  // mensagem" até um reload completo.
  it("does not re-apply the conversation that is already open", () => {
    const result = resolveDeepLinkConversation({
      conversations: list,
      deepLinkConvId: "conv-b",
      activeConversationId: "conv-b",
    });
    expect(result).toEqual({ index: -1, conversation: null });
  });

  it("still resolves when a different conversation is open", () => {
    const result = resolveDeepLinkConversation({
      conversations: list,
      deepLinkConvId: "conv-c",
      activeConversationId: "conv-a",
      alreadyHandledId: "conv-old",
    });
    expect(result.conversation?.id).toBe("conv-c");
  });

  it("treats ids as exact matches, not prefixes", () => {
    const result = resolveDeepLinkConversation({
      conversations: [conversation("conv-abc")],
      deepLinkConvId: "conv-a",
    });
    expect(result).toEqual({ index: -1, conversation: null });
  });
});
