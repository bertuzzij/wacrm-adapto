"use client";

import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { shouldOpenTouchToolbar } from "@/lib/inbox/context-menu";
import { getAvailableMessageActions } from "@/adapto/inbox/message-menu/rules";
import { MessageActionMenu } from "@/adapto/inbox/message-menu/message-action-menu";
import type { Message } from "@/types";
import { useTranslations } from "next-intl";

interface MessageActionsProps {
  message: Message;
  onReply: () => void;
  onReact: (emoji: string) => void;
  onEdit?: () => void;
  onForward?: () => void;
  onCreateTask?: () => void;
  /** Oculta o botão/menu enquanto o modo de seleção múltipla estiver ativo. */
  hideToolbar?: boolean;
  children: ReactNode;
}

/**
 * Action-menu wrapper around a `<MessageBubble>`. The bubble itself stays a
 * pure presenter — this component owns the action surface (visible trigger
 * button on mobile + hover trigger on desktop + long-press support).
 */
export function MessageActions({
  message,
  onReply,
  onReact,
  onEdit,
  onForward,
  onCreateTask,
  hideToolbar = false,
  children,
}: MessageActionsProps) {
  const t = useTranslations("Inbox.actions");

  const [menuOpen, setMenuOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const lastPointerType = useRef<string | null>(null);

  const isAgent =
    message.sender_type === "agent" || message.sender_type === "bot";

  const capabilities = getAvailableMessageActions({
    message,
    hasEditHandler: Boolean(onEdit),
    hasForwardHandler: Boolean(onForward),
    hasCreateTaskHandler: Boolean(onCreateTask),
  });

  const handleContextMenu = (e: React.MouseEvent) => {
    if (hideToolbar) return;
    const target = e.target instanceof Element ? e.target : null;
    const openToolbar = shouldOpenTouchToolbar({
      pointerType: lastPointerType.current,
      coarsePointer: window.matchMedia("(hover: none) and (pointer: coarse)").matches,
      onLink: Boolean(target?.closest("a[href]")),
    });
    if (!openToolbar) return;
    e.preventDefault();
    setMenuOpen(true);
  };

  const handleCopy = async () => {
    const text = message.content_text ?? "";
    if (!text) {
      toast.error(t("nothingToCopy"));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(t("deleteConfirm"))) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/whatsapp/message", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message_id: message.id }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as
          | { error?: string }
          | null;
        toast.error(data?.error ?? t("deleteFailed"));
        return;
      }
      // A troca da bolha acontece pelo realtime: o UPDATE em messages
      // (content_type='deleted') chega como evento e o thread re-renderiza.
      toast.success(t("deleted"));
      setMenuOpen(false);
    } catch {
      toast.error(t("deleteFailed"));
    } finally {
      setDeleting(false);
    }
  };

  const actionMenu = !hideToolbar ? (
    <div className="mt-1 shrink-0">
      <MessageActionMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        isAgent={isAgent}
        capabilities={capabilities}
        deleting={deleting}
        onReact={onReact}
        onReply={onReply}
        onCopy={handleCopy}
        onForward={() => onForward?.()}
        onCreateTask={onCreateTask ? () => onCreateTask() : undefined}
        onEdit={() => onEdit?.()}
        onDelete={handleDelete}
      />
    </div>
  ) : null;

  // Row alignment lives here (not in MessageBubble) so the `group/actions`
  // hover region matches the bubble + action trigger width.
  return (
    <div
      className={cn(
        "flex w-full",
        isAgent ? "justify-end" : "justify-start",
      )}
      onPointerDown={(e) => {
        lastPointerType.current = e.pointerType;
      }}
      onContextMenu={handleContextMenu}
    >
      <div
        className={cn(
          "group/actions flex min-w-0 max-w-[85%] items-start gap-1 sm:max-w-[75%]",
        )}
      >
        {isAgent && actionMenu}
        {/* `min-w-0` lets this flex child actually respect the max-width cap.
         *  Default `min-width: auto` lets content (a long quote preview,
         *  an unbroken URL) push past the cap and shove the row past
         *  100%, which used to bleed across into the contact-sidebar
         *  area. See issue #165. */}
        <div className="min-w-0 flex-1">{children}</div>
        {!isAgent && actionMenu}
      </div>
    </div>
  );
}
