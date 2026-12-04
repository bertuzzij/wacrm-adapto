"use client";

import type { ClipboardEvent } from "react";
import { Loader2, Plus, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { GatedButton } from "@/components/ui/gated-button";
import { cn } from "@/lib/utils";
import { MAX_MULTI_IMAGE_DRAFTS, type ImageDraftItem } from "./rules";
import { InboxScheduleButton } from "@/adapto/agenda/components/inbox-schedule-button";

interface MultiImageDraftPreviewProps {
  conversationId?: string;
  drafts: readonly ImageDraftItem[];
  activeIndex: number;
  uploadingCount: number;
  busy: boolean;
  readOnly: boolean;
  captionMax: number;
  onSelect: (index: number) => void;
  onCaptionChange: (index: number, caption: string) => void;
  onRemoveItem: (index: number) => void;
  onDiscardAll: () => void;
  onAddMore: () => void;
  onScheduledSingle?: () => void;
  onSend: () => void;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
}

/**
 * Preview estilo WhatsApp Web para rascunho de 1 ou mais imagens:
 * - imagem ativa em destaque (com contador `1 / N`),
 * - faixa horizontal de miniaturas com remoção individual e botão `+`,
 * - campo de legenda independente por imagem + envio em lote.
 */
export function MultiImageDraftPreview({
  conversationId,
  drafts,
  activeIndex,
  uploadingCount,
  busy,
  readOnly,
  captionMax,
  onSelect,
  onCaptionChange,
  onRemoveItem,
  onDiscardAll,
  onAddMore,
  onScheduledSingle,
  onSend,
  onPaste,
}: MultiImageDraftPreviewProps) {
  const t = useTranslations("Inbox.composer");
  const tGate = useTranslations("GatedButton");

  const safeIndex = Math.min(Math.max(0, activeIndex), Math.max(0, drafts.length - 1));
  const active = drafts[safeIndex];
  const canAddMore = drafts.length + uploadingCount < MAX_MULTI_IMAGE_DRAFTS && !readOnly;

  return (
    <div className="rounded-xl border border-border bg-muted/40 p-3">
      {/* Cabeçalho + imagem ativa em destaque */}
      <div className="flex items-start gap-3">
        <div className="relative min-w-0 flex-1">
          {active ? (
            <div className="relative inline-flex max-w-full items-center justify-center overflow-hidden rounded-lg bg-muted/60">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={active.mediaUrl}
                alt={active.filename}
                className="max-h-48 max-w-full rounded-lg object-contain"
              />
              {drafts.length > 1 && (
                <span className="absolute left-2 top-2 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs">
                  {safeIndex + 1} / {drafts.length}
                </span>
              )}
            </div>
          ) : (
            <div className="flex h-32 items-center justify-center gap-2 rounded-lg bg-muted/60 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t("uploadingImages", { count: Math.max(1, uploadingCount) })}</span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onDiscardAll}
          aria-label={drafts.length > 1 ? t("removeAllAttachments") : t("removeAttachment")}
          title={drafts.length > 1 ? t("removeAllAttachments") : t("removeAttachment")}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Faixa de miniaturas + botão "+" para adicionar mais imagens */}
      <div className="mt-2.5 flex items-center gap-2 overflow-x-auto py-1">
        {drafts.map((item, idx) => {
          const isActive = idx === safeIndex;
          const hasCaption = item.caption.trim().length > 0;
          return (
            <div
              key={item.id}
              className="group relative h-14 w-14 shrink-0"
            >
              <button
                type="button"
                onClick={() => onSelect(idx)}
                aria-label={item.filename}
                aria-pressed={isActive}
                className={cn(
                  "h-full w-full overflow-hidden rounded-lg border bg-muted transition-all",
                  isActive
                    ? "border-primary ring-2 ring-primary ring-offset-1 ring-offset-background"
                    : "border-border opacity-80 hover:opacity-100",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.mediaUrl}
                  alt={item.filename}
                  className="h-full w-full object-cover"
                />
              </button>

              {hasCaption && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-1 left-1 h-1.5 w-1.5 rounded-full bg-primary shadow"
                />
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveItem(idx);
                }}
                aria-label={t("removeAttachment")}
                title={t("removeAttachment")}
                className={cn(
                  "absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-opacity hover:bg-destructive hover:text-destructive-foreground",
                  isActive ? "opacity-100" : "opacity-80 sm:opacity-0 sm:group-hover:opacity-100",
                )}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        {uploadingCount > 0 && (
          <div
            aria-label={t("uploadingImages", { count: uploadingCount })}
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-dashed border-border bg-muted/50 text-muted-foreground"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}

        {canAddMore && (
          <button
            type="button"
            disabled={busy}
            onClick={onAddMore}
            aria-label={t("addMorePhotos")}
            title={t("addMorePhotos")}
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-dashed border-border bg-muted/30 text-muted-foreground transition-colors hover:border-primary/60 hover:bg-muted/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Campo de legenda da imagem ativa + botão de enviar */}
      <div className="mt-2 flex items-end gap-2">
        <input
          value={active?.caption ?? ""}
          maxLength={captionMax}
          disabled={!active}
          onChange={(e) => {
            if (!active) return;
            onCaptionChange(safeIndex, e.target.value);
          }}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder={t("addCaption")}
          className="flex-1 rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-primary/50 disabled:opacity-50"
        />
        {conversationId && drafts.length === 1 && active ? (
          <InboxScheduleButton
            conversationId={conversationId}
            readOnly={readOnly}
            disabled={busy || uploadingCount > 0}
            draft={{
              messageType: "image",
              contentText: active.caption,
              mediaUrl: active.mediaUrl,
              mediaPath: active.path,
              filename: active.filename,
            }}
            onScheduled={onScheduledSingle}
            className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary"
          />
        ) : null}
        <GatedButton
          size="sm"
          canAct={!readOnly}
          gateReason={tGate("reasons.sendMessages")}
          disabled={busy || drafts.length === 0}
          onClick={onSend}
          title={
            drafts.length > 1
              ? t("sendImagesCount", { count: drafts.length })
              : t("send")
          }
          className={cn(
            "relative h-9 shrink-0 bg-primary hover:bg-primary/90 disabled:opacity-40",
            drafts.length > 1 ? "gap-1.5 px-3" : "w-9 p-0",
          )}
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
          {drafts.length > 1 && (
            <span className="text-xs font-semibold tabular-nums">
              {drafts.length}
            </span>
          )}
        </GatedButton>
      </div>
    </div>
  );
}
