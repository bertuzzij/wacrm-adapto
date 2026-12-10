"use client";

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  KeyboardEvent,
} from "react";
import {
  Send,
  Check,
  Pencil,
  LayoutTemplate,
  Paperclip,
  Image as ImageIcon,
  Video,
  FileText,
  Mic,
  Square,
  X,
  Loader2,
  Sparkles,
  Plus,
  MessageSquareDashed,
  Workflow,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { GatedButton } from "@/components/ui/gated-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCan } from "@/hooks/use-can";
import { EmojiButton } from "@/adapto/emoji-picker/picker";
import { insertEmojiAtSelection } from "@/adapto/emoji-picker/insert-emoji";
import { extractPastedFiles } from "@/adapto/inbox/paste";
import { MultiImageDraftPreview } from "@/adapto/inbox/multi-media/multi-image-preview";
import {
  MAX_MULTI_IMAGE_DRAFTS,
  buildMediaSendPayloads,
  nextActiveIndexAfterRemove,
  planImageBatch,
  uniqueUploadFile,
  type ImageDraftItem,
} from "@/adapto/inbox/multi-media/rules";
import { MentionButton } from "@/adapto/whatsapp-groups/mention-button";
import {
  wrapSelection,
  wrapKeyShortcut,
  startListItem,
  continueListOnEnter,
  type FormatterKind,
} from "@/adapto/whatsapp-formatting/editing";
import { FormatBar } from "@/adapto/whatsapp-formatting/format-bar";
import { MessagePreview } from "@/adapto/whatsapp-formatting/message-preview";
import { SpellcheckButton } from "@/adapto/inbox/spellcheck/spellcheck-button";
import { InboxScheduleButton } from "@/adapto/agenda/components/inbox-schedule-button";
import { useEntitlements } from "@/adapto/entitlements/context";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  uploadAccountMedia,
  deleteAccountMedia,
  MEDIA_MAX_BYTES_BY_KIND,
} from "@/lib/storage/upload-media";
import { ReplyQuote } from "./reply-quote";
import { useTranslations } from "next-intl";
import {
  InteractiveBuilder,
  blankButtonsPayload,
} from "@/components/interactive/interactive-builder";
import { validateInteractivePayload } from "@/lib/whatsapp/interactive";
import type { InteractiveMessagePayload, QuickReply } from "@/types";
import { QuickReplyPicker } from "./quick-reply-picker";
import { FlowRunPicker } from "@/components/flows/flow-run-picker";

/** Media content types an agent can send from the composer. */
export type ComposerMediaKind = "image" | "video" | "document" | "audio";

/** Supabase Storage bucket holding agent-sent chat attachments (migration 023). */
export const CHAT_MEDIA_BUCKET = "chat-media";

/** Meta caps media captions at 1024 chars. Enforced here and in the send route. */
export const MEDIA_CAPTION_MAX = 1024;

/** Hard cap on a single voice recording so it can't blow the upload/
 *  transcode limits — auto-stops the recorder when reached. */
const MAX_RECORDING_SECONDS = 5 * 60;

export interface SendMediaPayload {
  kind: ComposerMediaKind;
  /** Public chat-media URL Meta fetches at send time. */
  mediaUrl: string;
  /** Storage object path — lets the caller GC the object if the send fails. */
  path: string;
  /** Optional caption (image/video/document only). */
  caption?: string;
  /** Original file name — surfaced to the recipient for documents. */
  filename?: string;
  replyToId?: string;
}

interface ReplyDraft {
  /** Internal UUID of the message being replied to — sent back through onSend. */
  id: string;
  authorLabel: string;
  preview: string;
}

// Mirrors the chat-media bucket's allowed_mime_types (migration 023) for
// the file picker so unsupported files are rejected before upload rather
// than failing with a confusing Storage error. Audio has no picker — it's
// captured via the recorder.
const PICKER_ACCEPT: Record<"image" | "video" | "document", string> = {
  image: "image/png,image/jpeg,image/webp",
  video: "video/mp4,video/3gpp",
  document:
    "application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain",
};

interface MediaDraft {
  kind: ComposerMediaKind;
  mediaUrl: string;
  /** Storage path — used to GC the object if the draft is discarded. */
  path: string;
  filename: string;
  caption: string;
}

interface EditDraft {
  /** Internal UUID of the message being edited. */
  id: string;
  /** Original message text loaded into the composer. */
  text: string;
}

/**
 * Texto empurrado para o compositor por uma ação externa — hoje, o botão
 * "Usar no chat" do Copilot. O `id` muda a cada pedido para que o mesmo
 * texto possa ser aplicado novamente de propósito (e para que um pedido
 * novo nunca seja confundido com o anterior).
 */
export interface ExternalComposerText {
  id: string;
  text: string;
}

interface MessageComposerProps {
  conversationId: string;
  sessionExpired: boolean;
  /** Habilita o botão de menção; só grupo tem quem mencionar. */
  isGroup?: boolean;
  onSend: (text: string, replyToId?: string) => void;
  onSendMedia: (payload: SendMediaPayload) => void;
  onSendMediaBatch?: (payloads: SendMediaPayload[]) => void;
  onSendInteractive: (payload: InteractiveMessagePayload, replyToId?: string) => void;
  onOpenTemplates: () => void;
  replyTo?: ReplyDraft | null;
  onClearReply?: () => void;
  editingMessage?: EditDraft | null;
  onSaveEdit?: (messageId: string, newText: string) => Promise<boolean>;
  onCancelEdit?: () => void;
  /** Texto vindo de fora (ex.: Copilot) para entrar no campo de mensagem. */
  externalText?: ExternalComposerText | null;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Worker that encodes mic input to Ogg/Opus entirely in the browser
 *  (vendored from opus-recorder into /public). Recording client-side in a
 *  Meta-accepted format means no server ffmpeg / transcode step. */
const OPUS_ENCODER_PATH = "/opus/encoderWorker.min.js";

export function MessageComposer({
  conversationId,
  sessionExpired,
  isGroup = false,
  onSend,
  onSendMedia,
  onSendMediaBatch,
  onSendInteractive,
  onOpenTemplates,
  replyTo,
  onClearReply,
  editingMessage,
  onSaveEdit,
  onCancelEdit,
  externalText,
}: MessageComposerProps) {
  const t = useTranslations("Inbox.composer");
  const tGate = useTranslations("GatedButton");
  const { hasModule } = useEntitlements();
  const templatesEnabled = hasModule("templates");
  const aiEnabled = hasModule("ai_agents");
  const flowsEnabled = hasModule("flows");

  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Sincroniza o texto do compositor ao entrar ou sair do modo de edição
  // (padrão sem setState em useEffect).
  const [prevEditingId, setPrevEditingId] = useState<string | null>(null);
  const editingId = editingMessage?.id ?? null;
  if (editingId !== prevEditingId) {
    setPrevEditingId(editingId);
    setText(editingMessage ? editingMessage.text : "");
  }

  // Enter-to-send only on devices with a mouse/keyboard (fine pointer).
  // On touch devices (phones) Enter inserts a newline and the Send button
  // is the only way to send — there's no practical Shift+Enter on a phone,
  // so intercepting Enter there blocks multi-line messages.
  const [enterSends, setEnterSends] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(pointer: fine)");
    const apply = () => setEnterSends(mq.matches);
    apply();
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);

  // Interactive-message builder dialog + quick-reply picker.
  const [interactiveOpen, setInteractiveOpen] = useState(false);
  const [interactivePayload, setInteractivePayload] =
    useState<InteractiveMessagePayload>(blankButtonsPayload);
  const [savingQuickReply, setSavingQuickReply] = useState(false);
  const [quickReplyOpen, setQuickReplyOpen] = useState(false);
  const [flowRunOpen, setFlowRunOpen] = useState(false);

  // Media attachment state. `draft` holds a single video/document/audio
  // draft; `imageDrafts` holds 1..N staged images (WhatsApp-style multi-attach).
  const [draft, setDraft] = useState<MediaDraft | null>(null);
  const [imageDrafts, setImageDrafts] = useState<ImageDraftItem[]>([]);
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  const [uploadingImagesCount, setUploadingImagesCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  // Mirror of `draft` and `imageDrafts` for the unmount cleanup, which can't
  // read render state. `uploadSessionRef` invalidates in-flight image uploads
  // if the user discards or unmounts mid-upload so they get GC'd immediately.
  const draftRef = useRef<MediaDraft | null>(null);
  const imageDraftsRef = useRef<ImageDraftItem[]>([]);
  const uploadSessionRef = useRef(0);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    imageDraftsRef.current = imageDrafts;
  }, [imageDrafts]);

  // Best-effort GC of a staged object the user never sent. Fire-and-forget.
  const removeStaged = useCallback((path: string | undefined) => {
    if (!path) return;
    void deleteAccountMedia(CHAT_MEDIA_BUCKET, path).catch(() => {});
  }, []);

  // Voice recording state. The recorder encodes Ogg/Opus in-browser
  // (opus-recorder) so there's no server-side transcode.
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const recorderRef = useRef<import("opus-recorder").default | null>(null);
  const cancelledRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Viewers (read-only role) can browse the inbox but never send.
  // For solo users this is always true — single-owner accounts pass
  // every capability — so the disabled branch is a no-op there.
  const canSend = useCan("send-messages");
  const readOnly = !canSend;
  // Media (like free-form text) is only allowed inside the 24h window.
  const inputsDisabled = readOnly || sessionExpired;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Tear down any live recording + timer on unmount so a mid-record
  // navigation doesn't leak the mic, and GC a staged-but-unsent
  // attachment so it doesn't orphan in the bucket.
  useEffect(() => {
    return () => {
      clearTimer();
      cancelledRef.current = true;
      uploadSessionRef.current += 1;
      // stop() releases the mic stream + audio context inside opus-recorder.
      void recorderRef.current?.stop().catch(() => {});
      removeStaged(draftRef.current?.path);
      for (const item of imageDraftsRef.current) {
        removeStaged(item.path);
      }
    };
  }, [clearTimer, removeStaged]);

  const showingImageDrafts = imageDrafts.length > 0 || uploadingImagesCount > 0;
  const showingTextarea = !showingImageDrafts && !draft && !recording;

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const scrollTop = el.scrollTop;
    // Measure wrapping at the full width, without a temporary scrollbar.
    el.style.overflowY = "hidden";
    el.style.height = "auto";
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${el.scrollHeight + borders}px`;
    el.style.overflowY = "";
    el.scrollTop = scrollTop;
  }, []);

  useLayoutEffect(() => {
    if (showingTextarea) adjustHeight();
  }, [text, showingTextarea, adjustHeight]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!showingTextarea || !el || typeof ResizeObserver === "undefined") return;

    let width = el.getBoundingClientRect().width;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      const nextWidth = el.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(adjustHeight);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [showingTextarea, adjustHeight]);

  // Foca o campo e posiciona o cursor no fim ao abrir uma mensagem para edição.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (editingId) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [editingId]);

  // Texto vindo de fora (Copilot → "Usar no chat"): entra no lugar do
  // rascunho atual e deixa o campo focado no fim para revisão. O `id` do
  // pedido evita reaplicar o mesmo texto a cada re-render.
  //
  // Se o atendente já estava escrevendo algo diferente, pede confirmação
  // antes de descartar o que digitou — a sugestão nunca apaga trabalho sem
  // aviso. O `id` é marcado como consumido antes da confirmação para que
  // cancelar não faça o React perguntar de novo no próximo render.
  //
  // O espelho do texto fica num efeito (e não no corpo do render): escrever
  // em ref durante o render é o que a regra `react-hooks/refs` proíbe.
  const lastExternalTextIdRef = useRef<string | null>(null);
  const currentTextRef = useRef(text);
  useEffect(() => {
    currentTextRef.current = text;
  }, [text]);

  useEffect(() => {
    if (!externalText || externalText.id === lastExternalTextIdRef.current) {
      return;
    }
    lastExternalTextIdRef.current = externalText.id;

    const incoming = externalText.text;
    const existing = currentTextRef.current.trim();
    const replacesDraft =
      Boolean(existing) &&
      existing !== incoming.trim() &&
      !window.confirm(t('replaceDraftConfirm'));
    if (replacesDraft) return;

    setText(incoming);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }, [externalText, t]);

  const handleSend = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || sending || sessionExpired) return;

    setSending(true);
    try {
      if (editingMessage && onSaveEdit) {
        const ok = await onSaveEdit(editingMessage.id, trimmed);
        if (ok) setText("");
        return;
      }
      onSend(trimmed, replyTo?.id);
      setText("");
    } finally {
      setSending(false);
    }
  }, [text, sending, sessionExpired, editingMessage, onSaveEdit, onSend, replyTo?.id]);

  // Insere o emoji onde o cursor está, como o WhatsApp faz. O `setTimeout`
  // é necessário porque o foco volta para o textarea só depois do
  // re-render que aplica o texto novo; focar antes disso perde o cursor.
  const handlePickEmoji = useCallback(
    (emoji: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? text.length;
      const end = el?.selectionEnd ?? text.length;

      const result = insertEmojiAtSelection(text, emoji, start, end);
      setText(result.text);

      window.setTimeout(() => {
        const node = textareaRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(result.caret, result.caret);
      }, 0);
    },
    [text]
  );

  // Menção: mesma inserção no cursor do emoji, com o `@telefone` e um
  // espaço depois. O espaço é deliberado — sem ele, quem digita em seguida
  // emenda o texto no número e a menção deixa de funcionar.
  const handlePickMention = useCallback(
    (phone: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? text.length;
      const end = el?.selectionEnd ?? text.length;

      const result = insertEmojiAtSelection(text, `@${phone} `, start, end);
      setText(result.text);

      window.setTimeout(() => {
        const node = textareaRef.current;
        if (!node) return;
        node.focus();
        node.setSelectionRange(result.caret, result.caret);
      }, 0);
    },
    [text]
  );

  // Formatação (barra): aplica/toggle o marcador na seleção atual. Mesma
  // mecânica do emoji — o foco volta com o cursor no lugar, com o setTimeout
  // esperando o re-render aplicar o texto.
  const handleFormat = useCallback(
    (kind: FormatterKind) => {
      const el = textareaRef.current;
      if (!el) return;
      const start = el.selectionStart ?? text.length;
      const end = el.selectionEnd ?? text.length;

      const result = wrapSelection({ text, start, end }, kind);
      if (!result.changed) return;

      setText(result.text);

      window.setTimeout(() => {
        const node = textareaRef.current;
        if (!node) return;
        node.focus();
        // Mantém a seleção interna (o conteúdo formatado), para encadear
        // outro formato ou digitar por cima.
        node.setSelectionRange(
          result.caret - result.selectedLength,
          result.caret,
        );
      }, 0);
    },
    [text]
  );

  // Lista: transforma a(s) linha(s) da seleção em itens `- `, ou remove o
  // prefixo se já são todos itens (toggle). Mesma mecânica de foco/cursor
  // da barra de formatação.
  const handleFormatList = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;

    const result = startListItem({ text, start, end });
    if (!result.changed) return;

    setText(result.text);

    window.setTimeout(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(result.caret, result.caret);
    }, 0);
  }, [text]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // Enter dentro de lista: continua com `- ` no item seguinte, ou sai
      // da lista quando o item está vazio — o comportamento do WhatsApp.
      // Antes dos atalhos e do Enter-to-send: lista tem prioridade sobre
      // enviar, porque quem está escrevendo uma lista não quer enviar no
      // primeiro Enter.
      if (e.key === "Enter" && !e.shiftKey) {
        const listResult = continueListOnEnter(
          text,
          e.currentTarget.selectionStart,
        );
        if (listResult) {
          e.preventDefault();
          setText(listResult.text);
          window.setTimeout(() => {
            const node = textareaRef.current;
            if (!node) return;
            node.setSelectionRange(listResult.caret, listResult.caret);
          }, 0);
          return;
        }
      }

      // Atalhos de formatação: Ctrl+B/I/E e Ctrl+Shift+X. Interceptados
      // AQUI e não na barra, porque o evento de teclado só existe no campo
      // com foco.
      if (e.ctrlKey || e.metaKey) {
        const result = wrapKeyShortcut(
          { text, start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd },
          e,
        );
        if (result.changed) {
          e.preventDefault();
          setText(result.text);
          window.setTimeout(() => {
            const node = textareaRef.current;
            if (!node) return;
            node.setSelectionRange(result.caret, result.caret + result.selectedLength);
          }, 0);
          return;
        }
      }

      if (e.key === "Escape" && editingMessage && onCancelEdit) {
        e.preventDefault();
        onCancelEdit();
        return;
      }

      if (e.key === "Enter" && !e.shiftKey && enterSends) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend, enterSends, text, editingMessage, onCancelEdit]
  );

  // Ask the AI assistant for a suggested reply and drop it into the
  // composer for the agent to edit + send. Read-only server-side —
  // nothing is sent until the agent hits Send.
  const handleDraft = useCallback(async () => {
    if (drafting) return;
    setDrafting(true);
    try {
      const res = await fetch("/api/ai/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "ai_not_configured") {
          toast.error(t("aiNotConfigured"));
        } else {
          toast.error(data.error ?? t("draftFailed"));
        }
        return;
      }
      const draftText = typeof data.draft === "string" ? data.draft.trim() : "";
      if (!draftText) {
        toast.error(t("draftEmpty"));
        return;
      }
      setText(draftText);
      // Drop the cursor at the end so the agent can tweak immediately.
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    } catch {
      toast.error(t("aiUnreachable"));
    } finally {
      setDrafting(false);
    }
  }, [drafting, conversationId, t]);

  const handleApplySpellcheck = useCallback(
    (correctedText: string) => {
      setText(correctedText);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    []
  );

  // ---- Interactive message + quick replies --------------------------

  const openInteractiveBuilder = useCallback(
    (seed?: InteractiveMessagePayload) => {
      setInteractivePayload(seed ?? blankButtonsPayload());
      setInteractiveOpen(true);
    },
    [],
  );

  const sendInteractive = useCallback(() => {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    onSendInteractive(interactivePayload, replyTo?.id);
    setInteractiveOpen(false);
    onClearReply?.();
  }, [interactivePayload, onSendInteractive, replyTo?.id, onClearReply]);

  // Persist the current builder payload as a reusable interactive snippet.
  const saveAsQuickReply = useCallback(async () => {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const title = window
      .prompt(t("quickReplyNamePrompt"))
      ?.trim();
    if (!title) return;
    setSavingQuickReply(true);
    try {
      const res = await fetch("/api/quick-replies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          kind: "interactive",
          interactive_payload: interactivePayload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t("quickReplySaveError"));
        return;
      }
      toast.success(t("quickReplySaved"));
    } catch {
      toast.error(t("quickReplySaveError"));
    } finally {
      setSavingQuickReply(false);
    }
  }, [interactivePayload, t]);

  // A picked quick reply: text fills the composer; interactive opens the
  // builder pre-filled so the agent can tweak before sending.
  const handlePickQuickReply = useCallback(
    (qr: QuickReply) => {
      setQuickReplyOpen(false);
      if (qr.kind === "interactive" && qr.interactive_payload) {
        openInteractiveBuilder(qr.interactive_payload);
        return;
      }
      const body = qr.content_text ?? "";
      // Separate the snippet from any existing draft with a newline so the
      // words don't run together ("Thanks" + "we'll…" → "Thankswe'll…").
      setText((prev) =>
        prev && !/\s$/.test(prev) ? `${prev}\n${body}` : `${prev}${body}`,
      );
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    [openInteractiveBuilder],
  );

  const clearImageDrafts = useCallback(
    (gc: boolean) => {
      uploadSessionRef.current += 1;
      if (gc) {
        for (const item of imageDraftsRef.current) {
          removeStaged(item.path);
        }
      }
      setImageDrafts([]);
      setActiveImageIndex(0);
    },
    [removeStaged],
  );

  // Upload a captured file to chat-media and stage it as a draft.
  const stageUpload = useCallback(
    async (kind: ComposerMediaKind, file: File) => {
      // Per-kind ceiling mirrors Meta's caps (image 5 MB, etc.) so we
      // reject before upload rather than orphaning an object that Meta
      // would then refuse at send.
      const max = MEDIA_MAX_BYTES_BY_KIND[kind];
      if (file.size > max) {
        toast.error(
          t("fileTooLarge", {
            size: (file.size / 1024 / 1024).toFixed(1),
            kind: t(`mediaKind.${kind}`),
            max: Math.round(max / 1024 / 1024),
          }),
        );
        return;
      }
      setBusy(true);
      try {
        const { publicUrl, path } = await uploadAccountMedia(CHAT_MEDIA_BUCKET, file);
        // Replacing an existing draft? GC the previous object(s) first.
        removeStaged(draftRef.current?.path);
        clearImageDrafts(true);
        setDraft({ kind, mediaUrl: publicUrl, path, filename: file.name, caption: "" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("uploadFailed"));
      } finally {
        setBusy(false);
      }
    },
    [removeStaged, clearImageDrafts, t],
  );

  // Upload 1..N imagens para o bucket `chat-media` e anexa à fila atual.
  const stageImageFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) return;

      const plan = planImageBatch(
        files,
        imageDraftsRef.current.length,
        MEDIA_MAX_BYTES_BY_KIND.image,
      );

      for (const file of plan.tooLarge) {
        toast.error(
          t("fileTooLarge", {
            size: (file.size / 1024 / 1024).toFixed(1),
            kind: t("mediaKind.image"),
            max: Math.round(MEDIA_MAX_BYTES_BY_KIND.image / 1024 / 1024),
          }),
        );
      }
      if (plan.unsupported.length > 0) {
        toast.error(t("unsupportedFilesSkipped", { count: plan.unsupported.length }));
      }
      if (plan.overLimitCount > 0) {
        toast.warning(
          t("tooManyImages", {
            max: MAX_MULTI_IMAGE_DRAFTS,
            added: plan.accepted.length,
          }),
        );
      }
      if (plan.accepted.length === 0) return;

      // Se havia vídeo/documento/áudio no rascunho, descarta antes de abrir imagens.
      if (draftRef.current) {
        removeStaged(draftRef.current.path);
        setDraft(null);
      }

      const session = uploadSessionRef.current;
      setBusy(true);
      setUploadingImagesCount((c) => c + plan.accepted.length);
      try {
        const settled = await Promise.allSettled(
          plan.accepted.map(async (file, idx) => {
            const nonce = `${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
            const uploadFile = uniqueUploadFile(file, nonce);
            const { publicUrl, path } = await uploadAccountMedia(
              CHAT_MEDIA_BUCKET,
              uploadFile,
            );
            const item: ImageDraftItem = {
              id: `${nonce}-${file.name}`,
              kind: "image",
              mediaUrl: publicUrl,
              path,
              filename: file.name,
              caption: "",
            };
            return item;
          }),
        );

        const uploaded: ImageDraftItem[] = [];
        let failedCount = 0;
        for (const res of settled) {
          if (res.status === "fulfilled") {
            uploaded.push(res.value);
          } else {
            failedCount += 1;
          }
        }

        // O usuário descartou/enviou ou desmontou o componente no meio do upload:
        // remove do Storage tudo que terminou tarde para não deixar órfão.
        if (uploadSessionRef.current !== session) {
          for (const item of uploaded) {
            removeStaged(item.path);
          }
          return;
        }

        if (failedCount > 0) {
          toast.error(t("uploadFailed"));
        }

        if (uploaded.length > 0) {
          const prevCount = imageDraftsRef.current.length;
          setImageDrafts((prev) => [...prev, ...uploaded]);
          if (prevCount === 0) {
            setActiveImageIndex(0);
          } else {
            setActiveImageIndex(prevCount);
          }
        }
      } finally {
        setUploadingImagesCount((c) => Math.max(0, c - plan.accepted.length));
        setBusy(false);
      }
    },
    [removeStaged, t],
  );

  const handlePicked = useCallback(
    (kind: "video" | "document", file: File | undefined) => {
      if (file) void stageUpload(kind, file);
    },
    [stageUpload],
  );

  // Colar um ou mais prints direto no campo (Ctrl+V).
  //
  // O gesto mais comum no atendimento: o cliente manda um erro, o atendente
  // recorta e cola. Se já houver imagens no rascunho ou se todas as entradas
  // forem imagens, elas entram na fila multi-imagem (como no WhatsApp).
  //
  // `preventDefault` só quando há arquivo: se o clipboard traz só texto, o
  // comportamento padrão do textarea/input deve seguir (colar o texto).
  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (readOnly || busy) return;

      const data = event.clipboardData;
      if (!data) return;

      const extracted = extractPastedFiles(
        Array.from(data.items ?? []).map((item) => ({
          kind: item.kind,
          type: item.type,
        })),
        Array.from(data.files ?? []),
        (index) => data.items[index]?.getAsFile() ?? null,
      );

      if (extracted.length === 0) return; // deixa o paste de texto seguir normalmente

      event.preventDefault();

      const imageFiles = extracted
        .filter((e) => e.kind === "image")
        .map((e) => e.file);
      if (imageFiles.length > 0 && (imageFiles.length === extracted.length || imageDraftsRef.current.length > 0)) {
        void stageImageFiles(imageFiles);
        return;
      }

      const first = extracted[0];
      if (first.kind === "image") {
        void stageImageFiles([first.file]);
      } else {
        void stageUpload(first.kind, first.file);
      }
    },
    [readOnly, busy, stageImageFiles, stageUpload],
  );

  // ---- Voice recording (client-side Ogg/Opus, no server transcode) ---

  // The encoded Ogg/Opus file from opus-recorder → upload as an audio
  // draft. WhatsApp renders Ogg/Opus as a playable voice note.
  const finalizeRecording = useCallback(
    async (bytes: Uint8Array) => {
      // Uint8Array is a valid BlobPart at runtime; the cast sidesteps the
      // lib.dom ArrayBufferLike-vs-ArrayBuffer generic mismatch.
      const file = new File([bytes as unknown as BlobPart], `voice-${Date.now()}.ogg`, {
        type: "audio/ogg",
      });
      if (file.size === 0) return; // cancelled / empty take
      if (file.size > MEDIA_MAX_BYTES_BY_KIND.audio) {
        toast.error(t("recordingTooLong"));
        return;
      }
      setBusy(true);
      try {
        const { publicUrl, path } = await uploadAccountMedia(CHAT_MEDIA_BUCKET, file);
        removeStaged(draftRef.current?.path);
        clearImageDrafts(true);
        setDraft({ kind: "audio", mediaUrl: publicUrl, path, filename: file.name, caption: "" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("uploadFailed"));
      } finally {
        setBusy(false);
      }
    },
    [removeStaged, clearImageDrafts, t],
  );

  const startRecording = useCallback(async () => {
    if (inputsDisabled || busy || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      toast.error(t("recordingUnsupported"));
      return;
    }
    try {
      // Lazy-load the encoder (≈400 KB worker) only when the user records,
      // keeping it out of the main bundle.
      const { default: Recorder } = await import("opus-recorder");
      const recorder = new Recorder({
        encoderPath: OPUS_ENCODER_PATH,
        numberOfChannels: 1,
        encoderApplication: 2048, // VOIP — tuned for speech
        encoderSampleRate: 48000,
        streamPages: false, // one callback with the complete file on stop
      });
      cancelledRef.current = false;
      recorder.ondataavailable = (bytes) => {
        if (cancelledRef.current) return;
        void finalizeRecording(bytes);
      };
      recorderRef.current = recorder;
      await recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      timerRef.current = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    } catch {
      void recorderRef.current?.stop().catch(() => {});
      recorderRef.current = null;
      toast.error(t("microphoneDenied"));
    }
  }, [inputsDisabled, busy, recording, finalizeRecording, t]);

  const stopRecording = useCallback(() => {
    clearTimer();
    setRecording(false);
    void recorderRef.current?.stop().catch(() => {});
  }, [clearTimer]);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    clearTimer();
    setRecording(false);
    void recorderRef.current?.stop().catch(() => {});
  }, [clearTimer]);

  // Auto-stop at the cap so a forgotten recording can't blow the
  // upload size limit.
  useEffect(() => {
    if (recording && recordSeconds >= MAX_RECORDING_SECONDS) {
      stopRecording();
    }
  }, [recording, recordSeconds, stopRecording]);

  // ---- Draft send / discard -----------------------------------------

  const sendDraft = useCallback(() => {
    if (!draft || busy) return;
    onSendMedia({
      kind: draft.kind,
      mediaUrl: draft.mediaUrl,
      path: draft.path,
      // Audio takes no caption (Meta rejects it). Everything else: the
      // trimmed caption, or undefined when blank.
      caption:
        draft.kind === "audio" ? undefined : draft.caption.trim() || undefined,
      filename: draft.kind === "document" ? draft.filename : undefined,
      replyToId: replyTo?.id,
    });
    // The object is now owned by the sent message — clear without GC.
    setDraft(null);
    onClearReply?.();
  }, [draft, busy, onSendMedia, replyTo?.id, onClearReply]);

  // Discard GCs the staged object — it was uploaded but never sent.
  const discardDraft = useCallback(() => {
    removeStaged(draft?.path);
    setDraft(null);
  }, [draft?.path, removeStaged]);

  const setCaption = useCallback((caption: string) => {
    setDraft((d) => (d ? { ...d, caption } : d));
  }, []);

  // ---- Multi-image draft send / discard / edit ----------------------

  const sendImageDrafts = useCallback(() => {
    if (imageDrafts.length === 0 || busy) return;
    const payloads = buildMediaSendPayloads(imageDrafts, replyTo?.id);
    // Os objetos agora pertencem às mensagens enviadas — limpa sem GC.
    clearImageDrafts(false);
    onClearReply?.();
    if (onSendMediaBatch) {
      onSendMediaBatch(payloads);
    } else {
      for (const payload of payloads) {
        onSendMedia(payload);
      }
    }
  }, [
    imageDrafts,
    busy,
    replyTo?.id,
    clearImageDrafts,
    onClearReply,
    onSendMediaBatch,
    onSendMedia,
  ]);

  const discardImageDrafts = useCallback(() => {
    clearImageDrafts(true);
  }, [clearImageDrafts]);

  const removeImageDraft = useCallback((index: number) => {
    const current = imageDraftsRef.current;
    const target = current[index];
    if (!target) return;
    removeStaged(target.path);
    setImageDrafts((prev) => prev.filter((_, i) => i !== index));
    setActiveImageIndex((prevActive) =>
      nextActiveIndexAfterRemove(current.length, prevActive, index),
    );
  }, [removeStaged]);

  const setImageCaption = useCallback((index: number, caption: string) => {
    setImageDrafts((prev) =>
      prev.map((item, i) => (i === index ? { ...item, caption } : item)),
    );
  }, []);

  // ---- Render --------------------------------------------------------

  return (
    <div
      className="border-t border-border bg-card p-3"
      // No PWA instalado o rodapé encosta na borda física da tela, e a
      // barra de gestos do Android / o indicador de home do iPhone ficam
      // POR CIMA. Sem este inset o usuário toca no ícone de enviar e o
      // gesto do sistema rouba o toque.
      style={{
        paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))",
      }}
    >
      {editingMessage && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border-l-2 border-primary bg-muted/70 px-3 py-1.5">
          <Pencil className="h-3.5 w-3.5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-primary">
              {t("editingMessage")}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {editingMessage.text}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelEdit}
            aria-label={t("cancelEdit")}
            title={t("cancelEdit")}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {replyTo && !editingMessage && (
        <div className="mb-2">
          <ReplyQuote
            authorLabel={replyTo.authorLabel}
            preview={replyTo.preview}
            onDismiss={onClearReply}
          />
        </div>
      )}
      {sessionExpired && (
        <div className="mb-2 flex items-center justify-between rounded-lg bg-amber-500/10 px-3 py-2">
          <p className="text-xs text-amber-400">
            {t("sessionExpiredHint")}
          </p>
          {templatesEnabled ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-amber-400 hover:text-amber-300"
              onClick={onOpenTemplates}
            >
              <LayoutTemplate className="mr-1 h-3 w-3" />
              {t("templates")}
            </Button>
          ) : null}
        </div>
      )}

      {/* Hidden file inputs driven by the attach menu. */}
      <input
        ref={imageInputRef}
        type="file"
        accept={PICKER_ACCEPT.image}
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) void stageImageFiles(files);
          e.target.value = "";
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept={PICKER_ACCEPT.video}
        className="hidden"
        onChange={(e) => {
          handlePicked("video", e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={documentInputRef}
        type="file"
        accept={PICKER_ACCEPT.document}
        className="hidden"
        onChange={(e) => {
          handlePicked("document", e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {showingImageDrafts ? (
        <MultiImageDraftPreview
          conversationId={conversationId}
          drafts={imageDrafts}
          activeIndex={activeImageIndex}
          uploadingCount={uploadingImagesCount}
          busy={busy}
          readOnly={readOnly}
          captionMax={MEDIA_CAPTION_MAX}
          onSelect={setActiveImageIndex}
          onCaptionChange={setImageCaption}
          onRemoveItem={removeImageDraft}
          onDiscardAll={discardImageDrafts}
          onAddMore={() => imageInputRef.current?.click()}
          onScheduledSingle={() => {
            imageDraftsRef.current = [];
            setImageDrafts([]);
            setActiveImageIndex(0);
          }}
          onSend={sendImageDrafts}
          onPaste={handlePaste}
        />
      ) : draft ? (
        <MediaDraftPreview
          conversationId={conversationId}
          draft={draft}
          busy={busy}
          readOnly={readOnly}
          onCaptionChange={setCaption}
          onDiscard={discardDraft}
          onScheduled={() => {
            draftRef.current = null;
            setDraft(null);
          }}
          onSend={sendDraft}
          t={t}
        />
      ) : recording ? (
        // Recording bar — replaces the composer while the mic is live.
        <div className="flex items-center gap-3 rounded-xl border border-border bg-muted px-4 py-2.5">
          <span className="flex h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-red-500" />
          <span className="flex-1 text-sm text-foreground">
            {t("recording", { current: formatDuration(recordSeconds), max: formatDuration(MAX_RECORDING_SECONDS) })}
          </span>
          <button
            type="button"
            onClick={cancelRecording}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-card hover:text-foreground"
          >
            {t("cancel")}
          </button>
          <Button
            size="sm"
            onClick={stopRecording}
            className="h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90"
            title={t("stopAndAttach")}
          >
            <Square className="h-4 w-4" />
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          {/* Action buttons. On mobile this group wraps to its own row
              below the textarea (basis-full + order-2) so the input gets
              the full width; on sm+ it sits inline before the textarea. */}
          <div className="order-2 flex basis-full items-end gap-2 sm:order-1 sm:basis-auto">
          {/* Attach menu — photo / video / document / voice. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={inputsDisabled || busy}
              title={
                readOnly
                  ? t("readOnlyTitle")
                  : inputsDisabled
                    ? undefined
                    : t("attachMedia")
              }
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md p-0 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Paperclip className="h-4 w-4" />
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              <DropdownMenuItem onClick={() => imageInputRef.current?.click()}>
                <ImageIcon className="mr-2 h-4 w-4" />
                {t("photo")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => videoInputRef.current?.click()}>
                <Video className="mr-2 h-4 w-4" />
                {t("video")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => documentInputRef.current?.click()}>
                <FileText className="mr-2 h-4 w-4" />
                {t("document")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void startRecording()}>
                <Mic className="mr-2 h-4 w-4" />
                {t("voiceNote")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* + menu — interactive messages + quick replies. Gated on the
              24h window like free-form text (interactive requires it). */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={inputsDisabled}
              title={
                readOnly
                  ? t("readOnlyTitle")
                  : inputsDisabled
                    ? undefined
                    : t("moreActions")
              }
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md p-0 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              <DropdownMenuItem onClick={() => openInteractiveBuilder()}>
                <MessageSquareDashed className="mr-2 h-4 w-4" />
                {t("interactiveMessage")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setQuickReplyOpen(true)}>
                <Zap className="mr-2 h-4 w-4" />
                {t("quickReplies")}
              </DropdownMenuItem>
              {/* Runnable flows. Hidden when the account has no Flows
                  entitlement — the route would 403 and the menu entry
                  would be a dead end. */}
              {flowsEnabled && (
                <DropdownMenuItem onClick={() => setFlowRunOpen(true)}>
                  <Workflow className="mr-2 h-4 w-4" />
                  {t("runFlow")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Emoji picker. Só o seletor; a inserção é feita no ponto do
              cursor pelo handler abaixo. */}
          <EmojiButton onPick={handlePickEmoji} disabled={inputsDisabled || busy} />

          {/* Formatação do WhatsApp: aplica os marcadores no texto. Os
              atalhos (Ctrl+B/I/E, Ctrl+Shift+X) ficam no onKeyDown do
              textarea. */}
          <FormatBar
            onFormat={handleFormat}
            onList={handleFormatList}
            disabled={inputsDisabled || busy}
          />

          {/* Menção: só em grupo, onde há outros participantes. Insere
              `@telefone ` no cursor — é o formato que o WhatsApp entende. */}
          {isGroup && (
            <MentionButton
              conversationId={conversationId}
              onPick={handlePickMention}
              disabled={inputsDisabled || busy}
            />
          )}

          {templatesEnabled ? (
            <GatedButton
              variant="ghost"
              size="sm"
              canAct={!readOnly}
              gateReason={tGate("reasons.sendMessages")}
              title={readOnly ? undefined : t("sendTemplate")}
              className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-foreground"
              onClick={onOpenTemplates}
            >
              <LayoutTemplate className="h-4 w-4" />
            </GatedButton>
          ) : null}

          {aiEnabled ? (
            <>
              <SpellcheckButton
                text={text}
                conversationId={conversationId}
                readOnly={readOnly}
                disabled={inputsDisabled || busy || drafting}
                onApply={handleApplySpellcheck}
              />

              <GatedButton
                variant="ghost"
                size="sm"
                canAct={!readOnly}
                gateReason={tGate("reasons.sendMessages")}
                disabled={drafting}
                title={readOnly ? undefined : t("draftWithAI")}
                className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary"
                onClick={handleDraft}
              >
                {drafting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
              </GatedButton>
            </>
          ) : null}
          </div>

          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            spellCheck={true}
            placeholder={
              readOnly
                ? t("readOnlyPlaceholder")
                : sessionExpired
                  ? t("sessionExpiredPlaceholder")
                  : t("typeMessagePlaceholder")
            }
            disabled={sessionExpired || readOnly}
            rows={1}
            // Textarea keeps its own inline title — the GatedButton
            // wrapping pattern doesn't apply to non-button inputs.
            // The placeholder text also surfaces the read-only state.
            title={readOnly ? t("readOnlyTitle") : undefined}
            className={cn(
              "order-1 max-h-[min(18rem,40dvh)] min-w-0 flex-1 resize-none overflow-y-auto rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-primary/50 sm:order-2",
              (sessionExpired || readOnly) && "cursor-not-allowed opacity-50"
            )}
          />

          {!editingMessage ? (
            <InboxScheduleButton
              conversationId={conversationId}
              readOnly={readOnly}
              disabled={busy || sending}
              draft={
                text.trim()
                  ? { messageType: "text", contentText: text }
                  : null
              }
              onScheduled={() => setText("")}
              className="order-1 h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary sm:order-3"
            />
          ) : null}

          <GatedButton
            size="sm"
            canAct={!readOnly}
            gateReason={tGate("reasons.sendMessages")}
            disabled={!text.trim() || sessionExpired || sending}
            onClick={handleSend}
            title={editingMessage ? t("saveEdit") : undefined}
            className="order-1 h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90 disabled:opacity-40 sm:order-3"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : editingMessage ? (
              <Check className="h-4 w-4" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </GatedButton>
        </div>
      )}

      {/* Hint sits outside the flex row so its height doesn't push
          `items-end` buttons below the textarea. Indented to line up
          under the textarea left edge. */}
      {/* A dica "Toque em ✨ para redigir" saiu do rodapé: repetia, embaixo
          do campo, o que o próprio botão ✨ na barra já mostra. Em notebook
          ela ainda ficava deslocada do texto por causa do recuo fixo. */}

      {/* Live preview: como a bolha vai renderizar. Só aparece quando há
          marcador no texto — sem formatação é ruído, não ajuda. */}
      <MessagePreview text={text} />

      {/* Interactive-message builder dialog. */}
      <Dialog open={interactiveOpen} onOpenChange={setInteractiveOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("interactiveMessage")}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-y-auto">
            <InteractiveBuilder
              value={interactivePayload}
              onChange={setInteractivePayload}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingQuickReply}
              onClick={saveAsQuickReply}
            >
              {savingQuickReply ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <Zap className="mr-1 h-4 w-4" />
              )}
              {t("saveAsQuickReply")}
            </Button>
            <Button onClick={sendInteractive}>
              <Send className="mr-1 h-4 w-4" />
              {t("send")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quick-reply picker. */}
      <QuickReplyPicker
        open={quickReplyOpen}
        onOpenChange={setQuickReplyOpen}
        onPick={handlePickQuickReply}
      />

      {/* Flow runner. Sends on click — no composer draft involved. */}
      {flowsEnabled && (
        <FlowRunPicker
          open={flowRunOpen}
          onOpenChange={setFlowRunOpen}
          conversationId={conversationId}
        />
      )}
    </div>
  );
}

/**
 * Staged-attachment preview with caption + send/discard. Declared at
 * module scope (not nested in MessageComposer) so React keeps it mounted
 * across the parent's re-renders — a nested component would remount the
 * caption input on every keystroke and drop focus.
 */
function MediaDraftPreview({
  conversationId,
  draft,
  busy,
  readOnly,
  onCaptionChange,
  onDiscard,
  onScheduled,
  onSend,
  t,
}: {
  conversationId: string;
  draft: MediaDraft;
  busy: boolean;
  readOnly: boolean;
  onCaptionChange: (caption: string) => void;
  onDiscard: () => void;
  onScheduled: () => void;
  onSend: () => void;
  t: ReturnType<typeof useTranslations>;
}) {
  const tGate = useTranslations("GatedButton");
  return (
    <div className="rounded-xl border border-border bg-muted/40 p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {draft.kind === "image" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={draft.mediaUrl}
              alt={draft.filename}
              className="max-h-40 rounded-lg object-cover"
            />
          )}
          {draft.kind === "video" && (
            <video src={draft.mediaUrl} controls className="max-h-40 rounded-lg" />
          )}
          {draft.kind === "audio" && (
            <audio src={draft.mediaUrl} controls className="w-full" />
          )}
          {draft.kind === "document" && (
            <div className="flex items-center gap-2 text-sm text-foreground">
              <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />
              <span className="truncate">{draft.filename}</span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onDiscard}
          aria-label={t("removeAttachment")}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-2 flex items-end gap-2">
        {draft.kind !== "audio" && (
          <input
            value={draft.caption}
            maxLength={MEDIA_CAPTION_MAX}
            onChange={(e) => onCaptionChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSend();
              }
            }}
            placeholder={t("addCaption")}
            className="flex-1 rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-primary/50"
          />
        )}
        <InboxScheduleButton
          conversationId={conversationId}
          readOnly={readOnly}
          disabled={busy}
          draft={{
            messageType: draft.kind,
            contentText: draft.caption,
            mediaUrl: draft.mediaUrl,
            mediaPath: draft.path,
            filename: draft.filename,
          }}
          onScheduled={onScheduled}
          className={cn(
            "h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary",
            draft.kind === "audio" && "ml-auto",
          )}
        />
        <GatedButton
          size="sm"
          canAct={!readOnly}
          gateReason={tGate("reasons.sendMessages")}
          disabled={busy}
          onClick={onSend}
          className="h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90 disabled:opacity-40"
        >
          <Send className="h-4 w-4" />
        </GatedButton>
      </div>
    </div>
  );
}
