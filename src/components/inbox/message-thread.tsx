"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePresence } from "@/hooks/use-presence";
import { PresenceDot } from "@/components/presence/presence-dot";
import { presenceLabel } from "@/lib/presence";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  Profile,
  InteractiveMessagePayload,
} from "@/types";
import {
  MessageSquare,
  ChevronDown,
  UserPlus,
  Check,
  Clock,
  ArrowLeft,
  RefreshCw,
  RotateCcw,
  PanelRightOpen,
  PanelRightClose,
  Phone,
  Video,
} from "lucide-react";
import { format, isToday, isYesterday } from "date-fns";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MessageBubble } from "./message-bubble";
import { MessageActions } from "./message-actions";
import { MediaLightbox } from "./media-lightbox";
import { useRealtimeBus } from "@/adapto/realtime/realtime-bus";
import { useWhatsAppCalls } from "@/adapto/whatsapp-calls/call-provider";
import { CallTimelineCard } from "@/adapto/whatsapp-calls/call-timeline-card";
import type { WhatsAppCallRecord } from "@/adapto/whatsapp-calls/types";
import { ConversationScheduledBanner } from "@/adapto/agenda/components/conversation-scheduled-banner";
import { collectMediaGallery } from "@/lib/media/gallery";
import {
  MessageComposer,
  type ExternalComposerText,
  type SendMediaPayload,
} from "./message-composer";
import { TemplatePicker } from "./template-picker";
import { AiThreadBanner } from "./ai-thread-banner";
import { ConversationAiAgentBar } from "@/adapto/ai-orchestration/components/conversation-agent-bar";
import { useEntitlements } from "@/adapto/entitlements/context";
import { buildReplyPreview } from "./reply-quote";
import {
  renderTemplateBody,
  templateHeaderMediaUrl,
} from "@/lib/whatsapp/template-body";
import {
  matchMessageTemplate,
  templateNamesInMessages,
} from "@/lib/whatsapp/template-message-view";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { resolveAssignmentResult } from "@/lib/inbox/assignment";
import { resolveMessagingWindow } from "@/adapto/messaging-window/config";
import { failedDraftFrom, retryNeedsConfirm } from "@/adapto/inbox/retry";
import { ScrollToBottomButton } from "@/adapto/inbox/scroll-to-bottom-button";
import { CopilotPanel } from "@/adapto/inbox/copilot/copilot-panel";
import { ForwardSelectionBar } from "@/adapto/inbox/forward/selection-bar";
import { ForwardDialog } from "@/adapto/inbox/forward/forward-dialog";
import {
  TaskDialog,
  type TaskDialogInitialContext,
} from "@/adapto/tasks/components/task-dialog";
import { buildSourceMessagePreview } from "@/adapto/tasks/rules";
import {
  MAX_FORWARD_MESSAGES,
  canForwardMessage,
} from "@/adapto/inbox/forward/rules";
import {
  MULTI_IMAGE_SEND_DELAY_MS,
  TRANSIENT_GATEWAY_RETRY_DELAYS_MS,
  isTransientGatewayError,
} from "@/adapto/inbox/multi-media/rules";
import { useMessagingWindowEnabled } from "@/adapto/messaging-window/use-messaging-window";
import {
  businessReactionOn,
  withBusinessReaction,
} from "@/lib/inbox/business-reaction";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  confirmedSendUpdate,
  isTempMessage,
  newTempMessageId,
} from "@/lib/inbox/optimistic-messages";

const MESSAGE_PAGE_SIZE = 200;

/**
 * Avisa o servidor que a conversa foi lida — o que, em modo WAHA, dispara o
 * `sendSeen` e faz o contato parar de ver "não lida" (e o tique azul
 * aparecer para ele).
 *
 * "Dispara e esquece" de propósito: o badge do CRM já zerou localmente e no
 * banco, então uma falha aqui não pode virar erro visível. Se a rede cair,
 * a próxima vez que a conversa for aberta tenta de novo.
 *
 * Sem `catch` ruidoso: um erro no console a cada conversa aberta sem
 * conexão poluiria o log sem ação possível.
 */
function notifyConversationRead(conversationId: string): void {
  void fetch(`/api/adapto/conversations/${conversationId}/read`, {
    method: "POST",
    keepalive: true,
  }).catch(() => {
    /* best-effort — ver comentário acima */
  });
}

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  onMessagesLoaded: (messages: Message[], conversationId: string) => void;
  onOlderMessagesLoaded?: (messages: Message[]) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
  ) => void;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /**
   * Desktop-only contact-panel toggle. The page owns the open/closed
   * state (it's the one that renders the sidebar), so the thread just
   * reflects it and asks the page to flip it. Both optional so existing
   * callers keep working; the toggle button only renders when
   * `onToggleContactPanel` is wired up.
   */
  contactPanelOpen?: boolean;
  onToggleContactPanel?: () => void;
}

function formatDateSeparator(dateStr: string, t: ReturnType<typeof useTranslations>): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("today");
  if (isYesterday(date)) return t("yesterday");
  return format(date, "MMMM d, yyyy");
}

type TimelineItem =
  | { kind: "message"; sortAt: string; message: Message }
  | { kind: "call"; sortAt: string; call: WhatsAppCallRecord };

function groupTimelineByDate(messages: Message[], calls: WhatsAppCallRecord[]) {
  const combined: TimelineItem[] = [
    ...messages.map((message) => ({
      kind: "message" as const,
      sortAt: message.created_at,
      message,
    })),
    ...calls.map((call) => ({
      kind: "call" as const,
      sortAt: call.started_at,
      call,
    })),
  ].sort((a, b) => Date.parse(a.sortAt) - Date.parse(b.sortAt));

  const groups: { date: string; items: TimelineItem[] }[] = [];
  let currentDate = "";

  for (const item of combined) {
    const day = format(new Date(item.sortAt), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: item.sortAt, items: [item] });
    } else {
      groups[groups.length - 1].items.push(item);
    }
  }

  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-muted-foreground" },
];

/**
 * WhatsApp-style doodle background applied to the chat area (both the
 * active thread and the empty state). The SVG tile lives at
 * `/public/inbox-doodle.svg`; the slate-950 colour sits underneath so
 * the doodles read as a subtle pattern rather than a stark grid.
 *
 * Defined once at module scope so the two render paths can't drift —
 * if we ever switch the asset, both spots update together.
 */
const DOODLE_BG_CLASSES =
  "bg-background bg-[url('/inbox-doodle.svg')] bg-repeat";

export function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onOlderMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onAssignChange,
  onBack,
  resyncToken = 0,
  onRefresh,
  contactPanelOpen,
  onToggleContactPanel,
}: MessageThreadProps) {
  const t = useTranslations("Inbox.messageThread");
  const tTimer = useTranslations("Inbox.sessionTimer");
  const tQuote = useTranslations("Inbox.replyQuote");
  const tActions = useTranslations("Inbox.actions");
  const tForward = useTranslations("Inbox.forward");

  const { user, accountId, canSendMessages } = useAuth();
  const realtimeBus = useRealtimeBus();
  const whatsappCalls = useWhatsAppCalls();
  const [conversationCalls, setConversationCalls] = useState<WhatsAppCallRecord[]>([]);
  const { hasModule } = useEntitlements();
  const aiEnabled = hasModule("ai_agents");
  const templatesEnabled = hasModule("templates");
  // Ligado por omissão: até a leitura chegar, vale a regra que já existia.
  const enforceWindow = useMessagingWindowEnabled(accountId);
  const { getPresence, getRow, now } = usePresence();
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const [olderPages, setOlderPages] = useState<{
    conversationId: string;
    hasOlder: boolean;
  } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profilesVersion, setProfilesVersion] = useState(0);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  const [sentTemplates, setSentTemplates] = useState<MessageTemplate[]>([]);
  const sentTemplateNames = useMemo(
    () => templateNamesInMessages(messages).join("\n"),
    [messages],
  );
  useEffect(() => {
    if (!sentTemplateNames) return;

    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_templates")
        .select("*")
        .in("name", sentTemplateNames.split("\n"));

      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch sent templates:", error);
        return;
      }
      setSentTemplates((data as MessageTemplate[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [sentTemplateNames]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isResyncing, setIsResyncing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  // Busca as últimas mensagens da conversa direto no WAHA e reprocessa apenas
  // as ausentes no CRM (útil quando uma mensagem chegou no celular mas não
  // apareceu no CRM por queda do túnel ou erro transitório).
  const handleResyncFromWhatsApp = useCallback(async () => {
    if (isResyncing || !conversation) return;
    setIsResyncing(true);
    try {
      const res = await fetch(`/api/adapto/conversations/${conversation.id}/resync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 30 }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        recovered?: number;
        failed?: number;
        error?: string;
      };
      if (!res.ok) {
        toast.error(json.error || t("resyncFailed"));
        return;
      }
      const recovered = json.recovered ?? 0;
      const failed = json.failed ?? 0;
      if (recovered > 0) {
        toast.success(t("resyncRecovered", { count: recovered }));
        onRefresh?.();
      } else if (failed > 0) {
        toast.error(t("resyncPartialFailed", { count: failed }));
      } else {
        toast.success(t("resyncUpToDate"));
      }
    } catch {
      toast.error(t("resyncFailed"));
    } finally {
      setIsResyncing(false);
    }
  }, [conversation, isResyncing, onRefresh, t]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);
  const [editingMessage, setEditingMessage] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [forwardDialogOpen, setForwardDialogOpen] = useState(false);
  const [taskDraft, setTaskDraft] = useState<TaskDialogInitialContext | null>(
    null,
  );
  // Texto que o Copilot empurra para o compositor ("Usar no chat"). Vive
  // aqui, e não no compositor, porque o painel e o campo de mensagem são
  // irmãos na mesma árvore — o `id` invalida cada pedido novo.
  const [copilotDraft, setCopilotDraft] =
    useState<ExternalComposerText | null>(null);
  // Which attachment the media viewer is showing. Lives here rather than in
  // the bubble so the viewer can page through every image/video in the
  // thread (issue #373). Paired with the conversation it belongs to and read
  // back through that check below, so switching threads closes the viewer
  // without an effect racing the messages refetch.
  const [openMedia, setOpenMedia] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);

  // Profiles are bounded by RLS to rows the current user is allowed to
  // see — today that's just the current user, but the dropdown keeps the
  // shape ready for shared-team workspaces without a refactor.
  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("*")
      .order("full_name")
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.error("Failed to fetch profiles:", error);
          return;
        }
        setProfiles((data as Profile[]) ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [profilesVersion]);

  // Janela de mensagens de 24h. A conta decide se ela vale: no modo WAHA
  // não existe janela, e bloquear o compositor ali impede responder uma
  // conversa que a Meta aceitaria. A aritmética vive em
  // src/adapto/messaging-window/config.ts, testada sem rede.
  const sessionInfo = useMemo(() => {
    if (!messages.length) return { expired: false, remaining: "" };

    // Find last customer message
    const lastCustomerMsg = [...messages]
      .reverse()
      .find((m) => m.sender_type === "customer");

    const state = resolveMessagingWindow(
      enforceWindow,
      lastCustomerMsg ? new Date(lastCustomerMsg.created_at) : null,
      new Date()
    );

    return {
      expired: state.expired,
      // next-intl recusa valor `undefined` na interpolação, então cada
      // rótulo recebe só os números que a sua frase realmente usa.
      remaining: tTimer(
        state.labelKey,
        state.labelKey === "xhRemaining"
          ? { hours: state.hours ?? 0 }
          : state.labelKey === "xmRemaining"
            ? { minutes: state.minutes ?? 0 }
            : undefined
      ),
    };
  }, [messages, tTimer, enforceWindow]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
  });

  const conversationId = conversation?.id;
  const hasUnread = (conversation?.unread_count ?? 0) > 0;
  const hasOlderMessages =
    !!olderPages && olderPages.conversationId === conversationId && olderPages.hasOlder;

  const mediaMessageId =
    openMedia && openMedia.conversationId === conversationId
      ? openMedia.messageId
      : null;
  const handleMediaChange = useCallback(
    (messageId: string | null) => {
      setOpenMedia(
        messageId && conversationId ? { conversationId, messageId } : null,
      );
    },
    [conversationId],
  );

  // Fetch messages whenever the selected conversation changes. Kept
  // separate from the unread-reset effect so that incoming messages
  // arriving while the thread is open don't trigger a full refetch —
  // they only flip hasUnread, which only the reset effect listens to.
  useEffect(() => {
    if (!conversationId) return;

    const supabase = createClient();
    let cancelled = false;

    (async () => {
      setLoading(true);

      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);

      if (cancelled) return;

      if (error) {
        console.error("Failed to fetch messages:", error);
      } else {
        const newestPage = ((data ?? []) as Message[]).slice().reverse();
        setOlderPages({
          conversationId,
          hasOlder: newestPage.length === MESSAGE_PAGE_SIZE,
        });
        onMessagesLoadedRef.current(newestPage, conversationId);
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus —
    // realtime is best-effort and any message events sent while the WS
    // was disconnected or throttled are otherwise lost.
  }, [conversationId, resyncToken]);

  const loadOlderMessages = useCallback(async () => {
    const oldest = messages.find((m) => !isTempMessage(m));
    if (!conversationId || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const { data, error } = await createClient()
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .lte("created_at", oldest.created_at)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);
      if (error) {
        console.error("Failed to fetch older messages:", error);
        toast.error(t("loadOlderFailed"));
        return;
      }
      const olderPage = ((data ?? []) as Message[]).slice().reverse();
      setOlderPages({
        conversationId,
        hasOlder: olderPage.length === MESSAGE_PAGE_SIZE,
      });
      const knownIds = new Set(messages.map((m) => m.id));
      const el = scrollRef.current;
      if (el && olderPage.some((m) => !knownIds.has(m.id))) {
        scrollAnchorRef.current = {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop,
        };
      }
      onOlderMessagesLoaded?.(olderPage);
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, loadingOlder, messages, onOlderMessagesLoaded, t]);

  // Reactions fetch — pulls the current state from the DB. Kept separate
  // from the channel subscription below so a `resyncToken` bump just
  // refetches the rows without also tearing down and rebuilding the
  // realtime channel.
  useEffect(() => {
    if (!conversationId) {
      setReactions([]);
      return;
    }
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_reactions")
        .select("*")
        .eq("conversation_id", conversationId);
      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch reactions:", error);
        return;
      }
      setReactions((data as MessageReaction[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions realtime subscription per conversation. Subscribing here
  // (not at the page level) keeps the channel scoped to the visible
  // conversation and avoids cross-conversation chatter on a busy inbox.
  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`reactions:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id)) return prev;
            // Swap any matching optimistic temp row for the real one so
            // the pill doesn't double up after a successful POST.
            const tempIdx = prev.findIndex(
              (r) =>
                r.id.startsWith("temp-") &&
                r.message_id === row.message_id &&
                r.actor_type === row.actor_type &&
                r.actor_id === row.actor_id,
            );
            if (tempIdx >= 0) {
              const copy = prev.slice();
              copy[tempIdx] = row;
              return copy;
            }
            return [...prev, row];
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const old = payload.old as Partial<MessageReaction>;
          if (!old?.id) return;
          setReactions((prev) => prev.filter((r) => r.id !== old.id));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  // Clear any in-progress reply/edit draft when the active conversation changes —
  // a quote or edit pulled from conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
    setEditingMessage(null);
    setSelectionMode(false);
    setSelectedMessageIds([]);
    setForwardDialogOpen(false);
    setTaskDraft(null);
    // Um rascunho do Copilot também pertence à conversa de origem.
    setCopilotDraft(null);
  }, [conversationId]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Guarding on hasUnread prevents the eq-update loop: once unread_count
  // is 0 the condition is false, so no further UPDATE is issued.
  useEffect(() => {
    if (!conversationId || !hasUnread) return;
    const supabase = createClient();
    supabase
      .from("conversations")
      .update({ unread_count: 0 })
      .eq("id", conversationId)
      .then(({ error }) => {
        if (error) console.error("Failed to reset unread_count:", error);
      });
  }, [conversationId, hasUnread]);

  // Avisa o WhatsApp (tique azul) SEMPRE que uma conversa é aberta.
  //
  // Separado do efeito acima de propósito: aquele só roda quando
  // `hasUnread > 0`, e há casos reais em que o contador já está zerado no
  // banco mas o WhatsApp nunca foi avisado — conversa lida no celular,
  // `sendSeen` que falhou antes, ou mensagens que chegaram enquanto o
  // navegador estava fechado. Naqueles, `hasUnread` é falso e o contato
  // ficaria com "não lida" para sempre.
  //
  // Depende só de `conversationId`, então dispara uma vez por conversa
  // aberta — não a cada mensagem que chega.
  useEffect(() => {
    if (!conversationId) return;
    notifyConversationRead(conversationId);
  }, [conversationId]);

  // Auto-scroll to bottom on new messages
  useLayoutEffect(() => {
    if (loading) return;
    const el = scrollRef.current;
    if (!el) return;
    const anchor = scrollAnchorRef.current;
    scrollAnchorRef.current = null;
    if (anchor) {
      el.scrollTop = el.scrollHeight - anchor.scrollHeight + anchor.scrollTop;
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  // Reenvio de mensagem que falhou.
  //
  // Recoloca o texto da bolha que falhou e dispara o envio de novo. A
  // bolha otimista antiga é atualizada para 'failed' e fica no histórico
  // visual até o envio novo dar certo — assim o atendente não perde o que
  // escreveu, mesmo que o primeiro reenvio também falhe.
  //
  // Confirmação depois de um minuto: uma mensagem que falhou há muito tempo
  // pode ter chegado e apenas não ter tido o status atualizado; mandar de
  // novo duplicaria do lado do cliente, sem desfazer.
  const handleSend = useCallback(
    async (text: string, replyToId?: string) => {
      if (!conversation) return;

      const tempId = newTempMessageId();

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "text",
        content_text: text,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            reply_to_message_id: replyToId,
            // As menções são extraídas no servidor, a partir dos membros
            // reais do grupo: a tela poderia mandar um telefone que o
            // atendente já apagou do texto, e o WhatsApp renderizaria um
            // chip de quem não foi mencionado.
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          toast.error(t("sendFailed", { reason }));
          // Mark the optimistic bubble as failed so the user sees what happened
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending".
        onUpdateMessage(tempId, confirmedSendUpdate(payload));
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t]
  );

  const handleSendMedia = useCallback(
    async (payload: SendMediaPayload) => {
      if (!conversation) return;

      // Documents show their filename in our own bubble (and to the
      // recipient as the Meta caption when no caption was typed); other
      // kinds use the caption as-is. Audio carries no caption.
      const contentText =
        payload.kind === "document"
          ? payload.caption || payload.filename || t("documentFallback")
          : payload.caption;

      const tempId = newTempMessageId();
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: payload.kind,
        content_text: contentText,
        media_url: payload.mediaUrl,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: payload.replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      const requestBody = JSON.stringify({
        conversation_id: conversation.id,
        message_type: payload.kind,
        media_url: payload.mediaUrl,
        content_text: contentText,
        filename: payload.filename,
        reply_to_message_id: payload.replyToId,
      });

      let lastReason: string | null = null;
      const maxAttempts = 1 + TRANSIENT_GATEWAY_RETRY_DELAYS_MS.length;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const res = await fetch("/api/whatsapp/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: requestBody,
          });

          const data = await res.json().catch(() => ({}));

          if (res.ok) {
            onUpdateMessage(tempId, confirmedSendUpdate(data));
            return;
          }

          const hasAppError =
            typeof data?.error === "string" && data.error.trim().length > 0;
          lastReason = hasAppError ? data.error : `HTTP ${res.status}`;

          if (
            isTransientGatewayError(res.status, hasAppError) &&
            attempt < TRANSIENT_GATEWAY_RETRY_DELAYS_MS.length
          ) {
            await new Promise((r) =>
              setTimeout(r, TRANSIENT_GATEWAY_RETRY_DELAYS_MS[attempt]),
            );
            continue;
          }

          break;
        } catch (err) {
          console.error("Failed to send media:", err);
          lastReason = err instanceof Error ? err.message : t("networkError");
          if (attempt < TRANSIENT_GATEWAY_RETRY_DELAYS_MS.length) {
            await new Promise((r) =>
              setTimeout(r, TRANSIENT_GATEWAY_RETRY_DELAYS_MS[attempt]),
            );
            continue;
          }
          break;
        }
      }

      const reason = lastReason ?? t("networkError");
      console.error("Failed to send media:", reason);
      toast.error(t("sendFailed", { reason }));
      // Mantém o arquivo no Storage para que o botão "Reenviar" na bolha
      // falhada consiga tentar novamente sem o atendente anexar de novo.
      onUpdateMessage(tempId, { status: "failed" });
    },
    [conversation, onNewMessage, onUpdateMessage, t],
  );

  // Reenvio de mensagem que falhou (texto ou mídia).
  //
  // - Mensagem persistida no banco (`!isTempMessage(id)`): chama
  //   `POST /api/adapto/messages/[id]/retry`, que reenvia e remove a bolha
  //   falhada antiga.
  // - Mensagem otimista local (`isTempMessage(id)`): reenvia texto ou mídia
  //   reutilizando a URL já subida no Storage.
  const handleRetry = useCallback(
    async (message: Message) => {
      const draft = failedDraftFrom(message);
      if (!draft) return;

      if (retryNeedsConfirm(message) && !window.confirm(t("retryConfirm"))) {
        return;
      }

      if (!isTempMessage(message)) {
        onUpdateMessage(message.id, { status: "sending" });
        try {
          const res = await fetch(`/api/adapto/messages/${message.id}/retry`, {
            method: "POST",
          });
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            error?: string;
          };
          if (!res.ok || !data.ok) {
            onUpdateMessage(message.id, { status: "failed" });
            toast.error(t("sendFailed", { reason: data.error || `HTTP ${res.status}` }));
            return;
          }
          onRefresh?.();
        } catch (err) {
          onUpdateMessage(message.id, { status: "failed" });
          const reason = err instanceof Error ? err.message : t("networkError");
          toast.error(t("sendFailed", { reason }));
        }
        return;
      }

      if (draft.kind !== "text" && draft.mediaUrl) {
        void handleSendMedia({
          kind: draft.kind,
          mediaUrl: draft.mediaUrl,
          path: "",
          caption: draft.text || undefined,
          filename: draft.kind === "document" ? draft.text || undefined : undefined,
          replyToId: draft.replyToId,
        });
        return;
      }

      void handleSend(draft.text, draft.replyToId);
    },
    [handleSend, handleSendMedia, onRefresh, onUpdateMessage, t]
  );

  // Envio sequencial de múltiplas imagens com pequeno espaçamento entre
  // chamadas para preservar a ordem e evitar 502 transitório no proxy/WAHA.
  const handleSendMediaBatch = useCallback(
    async (payloads: SendMediaPayload[]) => {
      for (let i = 0; i < payloads.length; i++) {
        await handleSendMedia(payloads[i]);
        if (i < payloads.length - 1) {
          await new Promise((r) => setTimeout(r, MULTI_IMAGE_SEND_DELAY_MS));
        }
      }
    },
    [handleSendMedia],
  );

  const handleSendInteractive = useCallback(
    async (payload: InteractiveMessagePayload, replyToId?: string) => {
      if (!conversation) return;

      const tempId = newTempMessageId();
      // Optimistic bubble — renders the buttons/list immediately via the
      // interactive_payload, same as the persisted row will.
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "interactive",
        content_text: payload.body,
        interactive_payload: payload,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "interactive",
            interactive_payload: payload,
            reply_to_message_id: replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send interactive message:", reason);
          toast.error(t("sendFailed", { reason }));
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, confirmedSendUpdate(data));
      } catch (err) {
        console.error("Failed to send interactive message:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t],
  );

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation) return;

      const supabase = createClient();
      await supabase
        .from("conversations")
        .update({ status })
        .eq("id", conversation.id);

      onStatusChange(conversation.id, status);
    },
    [conversation, onStatusChange]
  );

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (
      template: MessageTemplate,
      values: {
        body: string[];
        headerText?: string;
        buttonParams?: Record<number, string>;
      },
    ) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, values.body);
      const tempId = newTempMessageId();

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "template",
        content_text: renderedBody,
        media_url: templateHeaderMediaUrl(template) ?? undefined,
        template_name: template.name,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            // Structured params drive the new send-builder path
            // (header media + URL button substitution). Body values
            // are mirrored under both shapes so the route can fall
            // back if the template row isn't found locally.
            template_message_params: {
              body: values.body,
              headerText: values.headerText,
              buttonParams: values.buttonParams,
            },
            template_params: values.body,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          toast.error(t("sendTemplateFailed", { reason }));
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, confirmedSendUpdate(payload));
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("sendTemplateFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t],
  );

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Images + videos in the thread, in order — the set the media viewer
  // pages through with ← / →.
  const mediaGallery = useMemo(() => collectMediaGallery(messages), [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  const contactDisplayName =
    contact?.name || (contact ? contactHandle(contact) : "") || t("customer");

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? t("you") : contactDisplayName;
    },
    [contactDisplayName, t],
  );

  const handleStartReply = useCallback(
    (msg: Message) => {
      setEditingMessage(null);
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg, tQuote),
      });
    },
    [authorLabelFor, tQuote],
  );

  const handleStartEdit = useCallback((msg: Message) => {
    setReplyTo(null);
    setSelectionMode(false);
    setSelectedMessageIds([]);
    setEditingMessage({
      id: msg.id,
      text: msg.content_text ?? "",
    });
  }, []);

  const handleStartForward = useCallback((msg: Message) => {
    setReplyTo(null);
    setEditingMessage(null);
    setSelectionMode(true);
    setSelectedMessageIds([msg.id]);
  }, []);

  const handleCancelSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedMessageIds([]);
    setForwardDialogOpen(false);
  }, []);

  const handleCreateTaskFromMessage = useCallback(
    (msg: Message) => {
      if (!conversation) return;
      const preview = buildSourceMessagePreview({
        content_type: msg.content_type,
        content_text: msg.content_text,
      });
      const c = conversation.contact;
      setTaskDraft({
        title: preview.slice(0, 120),
        taskType: "reminder",
        contact: c
          ? {
              id: c.id,
              name: c.name ?? null,
              phone: c.phone ?? null,
              wa_username: c.wa_username ?? null,
              avatar_url: c.avatar_url ?? null,
            }
          : null,
        conversationId: conversation.id,
        sourceMessageId: isTempMessage(msg) ? null : msg.id,
        sourceMessagePreview: preview,
      });
    },
    [conversation],
  );

  const handleToggleSelectMessage = useCallback(
    (msg: Message) => {
      if (!canForwardMessage(msg)) return;
      setSelectedMessageIds((prev) => {
        if (prev.includes(msg.id)) {
          return prev.filter((id) => id !== msg.id);
        }
        if (prev.length >= MAX_FORWARD_MESSAGES) {
          toast.error(tForward("maxMessagesHint", { max: MAX_FORWARD_MESSAGES }));
          return prev;
        }
        return [...prev, msg.id];
      });
    },
    [tForward],
  );

  const handleSaveEdit = useCallback(
    async (messageId: string, newText: string): Promise<boolean> => {
      try {
        const res = await fetch("/api/whatsapp/message", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, text: newText }),
        });
        const data = (await res.json().catch(() => null)) as {
          error?: string;
          unchanged?: boolean;
          content_text?: string;
          edited_at?: string;
        } | null;

        if (!res.ok) {
          toast.error(data?.error ?? tActions("editFailed"));
          return false;
        }

        if (!data?.unchanged) {
          onUpdateMessage(messageId, {
            content_text: data?.content_text ?? newText,
            edited_at: data?.edited_at ?? new Date().toISOString(),
          });
          toast.success(tActions("edited"));
        }
        setEditingMessage(null);
        return true;
      } catch {
        toast.error(tActions("editFailed"));
        return false;
      }
    },
    [onUpdateMessage, tActions],
  );

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!user?.id || !conversation) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error(t("waitForSending"));
        return;
      }

      const convId = conversation.id;
      const userId = user.id;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        return withBusinessReaction(prev, {
          messageId,
          conversationId: convId,
          userId,
          emoji,
          now: new Date(),
        });
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : t("networkError");
        toast.error(t("reactionFailed", { reason }));
        setReactions(snapshot);
      }
    },
    [conversation, user?.id, t],
  );

  const handleAssignChange = useCallback(
    async (agentId: string | null) => {
      if (!conversation) return;

      const supabase = createClient();
      const { data, error } = await supabase
        .from("conversations")
        .update({ assigned_agent_id: agentId })
        .eq("id", conversation.id)
        .select("assigned_agent_id")
        .single();

      if (error) {
        console.error("Failed to update assignment:", error);
        toast.error(t("assignmentUpdateFailed"));
        return;
      }

      const { assignedAgentId, rejected } = resolveAssignmentResult(
        agentId,
        data?.assigned_agent_id,
      );
      if (rejected) {
        toast.error(t("assigneeNoLongerMember"));
        setProfilesVersion((v) => v + 1);
      }

      onAssignChange(conversation.id, assignedAgentId);
    },
    [conversation, onAssignChange, t],
  );

  useEffect(() => {
    if (!conversation?.id || conversation.kind === "group") {
      return;
    }
    const conversationId = conversation.id;
    const requestedAt = Date.now();
    const controller = new AbortController();
    fetch(`/api/adapto/calls?conversationId=${encodeURIComponent(conversation.id)}&limit=50`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { calls?: WhatsAppCallRecord[] } | null) => {
        if (!controller.signal.aborted && Array.isArray(data?.calls)) {
          const snapshot = data.calls;
          setConversationCalls((current) => {
            const rows = new Map(snapshot.map((row) => [row.id, row]));
            for (const row of current) {
              if (row.conversation_id !== conversationId) continue;
              const prior = rows.get(row.id);
              if ((!prior && Date.parse(row.updated_at) >= requestedAt) || (prior && row.updated_at > prior.updated_at)) {
                rows.set(row.id, row);
              }
            }
            return [...rows.values()];
          });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [conversation?.id, conversation?.kind, resyncToken]);

  useEffect(() => {
    if (!realtimeBus || !conversation?.id || conversation.kind === "group") return;
    return realtimeBus.subscribeCalls((event) => {
      if (event.eventType === "DELETE") return;
      const row = event.new;
      if (!row?.id || row.conversation_id !== conversation.id) return;
      setConversationCalls((prev) => {
        const idx = prev.findIndex((c) => c.id === row.id);
        if (idx === -1) return [row, ...prev];
        const next = [...prev];
        next[idx] = row;
        return next;
      });
    });
  }, [realtimeBus, conversation?.id, conversation?.kind]);

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", DOODLE_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <MessageSquare className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">
          {t("selectConversation")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("selectConversationHint")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contactHandle(contact);
  const threadCalls = conversationCalls.filter((call) => call.conversation_id === conversation.id);
  const timelineGroups = groupTimelineByDate(messages, threadCalls);
  const canStartCall = Boolean(
    whatsappCalls?.callsEnabled &&
      canSendMessages &&
      conversation.kind !== "group" &&
      contact.phone,
  );
  const callActionsDisabled = Boolean(
    whatsappCalls?.isBusy || whatsappCalls?.activeCall,
  );
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = profiles.find((p) => p.user_id === assignedAgentId);
  const assignLabel = assignedAgentId
    ? (currentAssignee?.full_name ?? t("assigned"))
    : t("assign");

  return (
    // `min-w-0` is load-bearing: the page already puts min-w-0 on the
    // thread's flex *wrapper* (issue #165), but this root keeps the
    // default `min-width: auto`, so a single wide message (long unbroken
    // URL/word) expands the whole thread past its flex share and the chat
    // paints on top of the contact sidebar at lg+ — outgoing bubbles get
    // clipped and the hover toolbar overlaps the Tags panel. Letting the
    // root shrink lets the bubbles' break-words / max-w caps apply.
    // Issue #257.
    <div className={cn("flex min-w-0 flex-1 flex-col", DOODLE_BG_CLASSES)}>
      {/* Header — solid card surface sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-3 py-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("backToConversations")}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">{displayName}</h2>
            <p className="truncate text-xs text-muted-foreground">
              {contactHandle(contact)}
            </p>
          </div>
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. */}
          <Badge
            variant="outline"
            className={cn(
              "ml-1 hidden gap-1 border-border text-[10px] sm:inline-flex sm:ml-2",
              sessionInfo.expired ? "text-red-400" : "text-primary"
            )}
          >
            <Clock className="h-3 w-3" />
            {sessionInfo.remaining}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          {canStartCall && (
            <>
              <button
                type="button"
                disabled={callActionsDisabled}
                onClick={() =>
                  void whatsappCalls?.startCall({
                    conversationId: conversation.id,
                    contactId: contact.id,
                    phone: contact.phone,
                    video: false,
                  })
                }
                aria-label="Ligar pelo WhatsApp"
                title="Ligar pelo WhatsApp (voz)"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-emerald-500 transition-colors hover:bg-emerald-500/15 disabled:opacity-50"
              >
                <Phone className="h-4 w-4" />
              </button>
              {whatsappCalls?.videoSupported && <button
                type="button"
                disabled={callActionsDisabled}
                onClick={() =>
                  void whatsappCalls?.startCall({
                    conversationId: conversation.id,
                    contactId: contact.id,
                    phone: contact.phone,
                    video: true,
                  })
                }
                aria-label="Chamada de vídeo pelo WhatsApp"
                title="Chamada de vídeo pelo WhatsApp"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-primary transition-colors hover:bg-primary/15 disabled:opacity-50"
              >
                <Video className="h-4 w-4" />
              </button>}
            </>
          )}
          {/* Contact-panel toggle — desktop only. The contact sidebar
              eats a chunk of horizontal width that crowds the thread on
              smaller laptops; this lets agents reclaim it when they just
              want to read and reply. Hidden on mobile, where the sidebar
              never renders as a permanent panel anyway. Issue #258. */}
          {onToggleContactPanel && (
            <button
              type="button"
              onClick={onToggleContactPanel}
              aria-label={
                contactPanelOpen ? t("hideContactPanel") : t("showContactPanel")
              }
              title={contactPanelOpen ? t("hideContact") : t("showContact")}
              aria-pressed={contactPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                contactPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              {contactPanelOpen ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Reprocessar mensagens ausentes direto do WhatsApp (WAHA). */}
          <button
            type="button"
            onClick={() => void handleResyncFromWhatsApp()}
            disabled={isResyncing}
            aria-label={t("resyncFromWhatsApp")}
            title={t("resyncFromWhatsApp")}
            className={cn(
              "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
            )}
          >
            <RotateCcw
              className={cn("h-3.5 w-3.5", isResyncing && "animate-spin")}
            />
          </button>

          {/* Manual refresh — forces a refetch of the messages + the
              conversation list (the parent bumps its resyncToken). Useful
              when realtime missed an event or the agent just wants to be
              sure nothing's stale. Only rendered when the parent wires
              up `onRefresh`. */}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={isRefreshing}
              aria-label={t("refreshConversation")}
              title={t("refresh")}
              className={cn(
                "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
              )}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
              />
            </button>
          )}

          {/* Status dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  currentStatus?.color ?? "text-muted-foreground"
                )}>
                {currentStatus ? t(`status${currentStatus.label}`) : t("status")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {STATUS_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handleStatusChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  {t(`status${opt.label}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Assign dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                assignedAgentId ? "text-primary" : "text-muted-foreground"
              )}
            >
              <UserPlus className="h-3 w-3" />
              <span className="hidden sm:inline">{assignLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {profiles.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-muted-foreground">
                  {t("noTeammates")}
                </DropdownMenuItem>
              ) : (
                profiles.map((p) => {
                  const isSelected = p.user_id === assignedAgentId;
                  const presence = getPresence(p.user_id);
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => handleAssignChange(p.user_id)}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-popover-foreground"
                      )}
                    >
                      <PresenceDot
                        status={presence}
                        label={presenceLabel(
                          presence,
                          getRow(p.user_id)?.last_seen_at ?? null,
                          now
                        )}
                        className="mr-2"
                      />
                      <span className="flex-1">
                        {p.full_name}
                        {p.user_id === user?.id ? t("me") : ""}
                      </span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedAgentId && (
                <>
                  <DropdownMenuSeparator className="bg-border" />
                  <DropdownMenuItem
                    onClick={() => handleAssignChange(null)}
                    className="text-sm text-muted-foreground"
                  >
                    {t("unassign")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Messages Area */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 && threadCalls.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <p className="text-sm text-muted-foreground">{t("noMessagesYet")}</p>
            <p className="text-xs text-muted-foreground">
              {t("sendTemplateHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {hasOlderMessages && onOlderMessagesLoaded && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void loadOlderMessages()}
                  disabled={loadingOlder}
                >
                  {loadingOlder ? t("loadingOlder") : t("loadOlder")}
                </Button>
              </div>
            )}
            {timelineGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="mb-4 flex items-center justify-center">
                  <span className="rounded-full bg-muted px-3 py-1 text-[10px] font-medium text-muted-foreground">
                    {formatDateSeparator(group.date, t)}
                  </span>
                </div>
                {/* Messages & Calls */}
                <div className="space-y-2">
                  {group.items.map((item) => {
                    if (item.kind === "call") {
                      return (
                        <CallTimelineCard
                          key={`call-${item.call.id}`}
                          call={item.call}
                          canCallBack={canStartCall && !callActionsDisabled}
                          onCallBack={() =>
                            void whatsappCalls?.startCall({
                              conversationId: conversation.id,
                              contactId: contact.id,
                              phone: contact.phone,
                              video: item.call.call_type === "video" && Boolean(whatsappCalls?.videoSupported),
                            })
                          }
                        />
                      );
                    }
                    const msg = item.message;
                    const parent = msg.reply_to_message_id
                      ? messagesById.get(msg.reply_to_message_id)
                      : null;
                    const reply = parent
                      ? {
                          authorLabel:
                            parent.sender_type === "agent" || parent.sender_type === "bot"
                              ? t("me") 
                              : contact?.name || contact?.phone || t("unknown"),
                          preview: buildReplyPreview(parent, tQuote),
                        }
                      : null;
                    const msgReactions = reactionsByMessageId.get(msg.id);
                    // Toggle is computed at the call site — no extra hook.
                    const handlePillToggle = (emoji: string) => {
                      const current = businessReactionOn(msgReactions, msg.id);
                      const next = current?.emoji === emoji ? "" : emoji;
                      void postReaction(msg.id, next);
                    };
                    const isSelectable = canForwardMessage(msg);
                    const isSelected =
                      selectionMode && selectedMessageIds.includes(msg.id);
                    const bubbleRow = (
                      <MessageActions
                        key={msg.id}
                        message={msg}
                        onReply={() => handleStartReply(msg)}
                        onEdit={() => handleStartEdit(msg)}
                        onForward={() => handleStartForward(msg)}
                        onCreateTask={() => handleCreateTaskFromMessage(msg)}
                        hideToolbar={selectionMode}
                        onReact={(emoji) => {
                          if (emoji) void postReaction(msg.id, emoji);
                        }}
                      >
                        <MessageBubble
                          message={msg}
                          authorName={
                            conversation.kind === "group"
                              ? (msg.sender_type === "agent" ||
                                msg.sender_type === "bot"
                                  ? (profiles.find(
                                      (p) => p.user_id === msg.sender_id
                                    )?.full_name ?? null)
                                  : // Membro externo do grupo: o nome vem do
                                    // próprio WhatsApp (PushName), gravado
                                    // pela migração 069. Antes daqui todo
                                    // mundo caía no mesmo "customer" sem
                                    // nome, e não dava para saber quem falou.
                                    (msg.author_name ?? null))
                              : null
                          }
                          template={
                            msg.content_type === "template"
                              ? matchMessageTemplate(msg, sentTemplates)
                              : null
                          }
                          reply={reply}
                          reactions={msgReactions}
                          onToggleReaction={handlePillToggle}
                          onOpenMedia={selectionMode ? undefined : handleMediaChange}
                          onRetry={handleRetry}
                        />
                      </MessageActions>
                    );

                    if (!selectionMode) return bubbleRow;

                    return (
                      <div
                        key={msg.id}
                        onClick={() => {
                          if (isSelectable) handleToggleSelectMessage(msg);
                        }}
                        className={cn(
                          "flex items-center gap-2.5 rounded-lg px-1.5 py-1 transition-colors",
                          isSelectable && "cursor-pointer hover:bg-muted/40",
                          isSelected && "bg-primary/10 hover:bg-primary/15",
                        )}
                      >
                        <div className="flex h-5 w-5 shrink-0 items-center justify-center">
                          {isSelectable && (
                            <span
                              className={cn(
                                "flex h-5 w-5 items-center justify-center rounded-full border transition-colors",
                                isSelected
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-muted-foreground/40 bg-card",
                              )}
                            >
                              {isSelected && <Check className="h-3 w-3" />}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">{bubbleRow}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
        <ScrollToBottomButton
          scrollRef={scrollRef}
          conversationId={conversation.id}
          messageCount={messages.length}
          loading={loading}
        />
        {/* Copilot: apoio sob demanda ao atendente. Só com o módulo de IA
            habilitado — a rota devolveria 403 sem ele. Fica na área de
            mensagens para flutuar sobre a conversa, não sobre o compositor. */}
        {aiEnabled ? (
          <CopilotPanel
            conversationId={conversation.id}
            messages={messages}
            canUseReply={canSendMessages}
            onUseReply={(text) =>
              setCopilotDraft({ id: newTempMessageId(), text })
            }
          />
        ) : null}
      </div>

      {/* AI auto-reply banner — take over an active bot, or resume it
          after a handoff. Renders nothing unless the account has
          auto-reply configured and the ai_agents module enabled. */}
      {aiEnabled ? (
        <>
          <AiThreadBanner
            conversationId={conversation.id}
            disabled={conversation.ai_autoreply_disabled ?? false}
            handoffSummary={conversation.ai_handoff_summary}
            assignedAgentId={assignedAgentId}
            currentUserId={user?.id}
            onChange={(patch) => {
              if ("assigned_agent_id" in patch) {
                onAssignChange(conversation.id, patch.assigned_agent_id ?? null);
              }
            }}
          />
          <ConversationAiAgentBar
            conversationId={conversation.id}
            disabled={conversation.ai_autoreply_disabled ?? false}
            assignedAgentId={assignedAgentId}
          />
        </>
      ) : null}

      {/* Mensagens agendadas pendentes para esta conversa */}
      <ConversationScheduledBanner conversationId={conversation.id} />

      {/* Composer — ou barra de seleção quando o atendente está encaminhando mensagens. */}
      {selectionMode ? (
        <ForwardSelectionBar
          selectedCount={selectedMessageIds.length}
          onCancel={handleCancelSelection}
          onForward={() => setForwardDialogOpen(true)}
        />
      ) : (
        <MessageComposer
          conversationId={conversation.id}
          sessionExpired={sessionInfo.expired}
          isGroup={conversation.kind === "group"}
          onSend={handleSend}
          onSendMedia={handleSendMedia}
          onSendMediaBatch={handleSendMediaBatch}
          onSendInteractive={handleSendInteractive}
          onOpenTemplates={handleOpenTemplates}
          replyTo={replyTo}
          onClearReply={() => setReplyTo(null)}
          editingMessage={editingMessage}
          onSaveEdit={handleSaveEdit}
          onCancelEdit={() => setEditingMessage(null)}
          externalText={copilotDraft}
        />
      )}
      {/* O aviso "mensagem enviada para o grupo" saiu daqui: ocupava uma
          faixa fixa no rodapé para dizer o que o próprio seletor de
          conversa já indica (o cabeçalho mostra o grupo, e o compositor só
          existe em conversa onde se pode responder). */}

      <ForwardDialog
        open={forwardDialogOpen}
        onOpenChange={setForwardDialogOpen}
        messageIds={selectedMessageIds}
        onForwarded={handleCancelSelection}
      />

      <TaskDialog
        open={Boolean(taskDraft)}
        onOpenChange={(open) => {
          if (!open) setTaskDraft(null);
        }}
        lockedContact={taskDraft?.contact ?? null}
        lockedConversationId={taskDraft?.conversationId ?? null}
        initialContext={taskDraft}
      />

      {templatesEnabled ? (
        <TemplatePicker
          open={templateModalOpen}
          onOpenChange={setTemplateModalOpen}
          onSelect={handleSendTemplate}
        />
      ) : null}

      {/* Full-size viewer for the thread's images/videos. Renders nothing
          until a bubble opens it. */}
      <MediaLightbox
        items={mediaGallery}
        activeId={mediaMessageId}
        onActiveIdChange={handleMediaChange}
        contactLabel={contactDisplayName}
      />
    </div>
  );
}
