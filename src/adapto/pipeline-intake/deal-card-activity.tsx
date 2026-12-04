"use client";

import Link from "next/link";
import type { Deal } from "@/types";
import { MessageSquare, Package, Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { formatProductChipsSummary } from "@/adapto/pipeline-products/rules";

function formatCompactTime(iso?: string | null): string | null {
  if (!iso) return null;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "agora";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

export function DealCardActivity({
  deal,
  onEdit,
}: {
  deal: Deal;
  onEdit?: (deal: Deal) => void;
}) {
  const t = useTranslations("Pipelines.autoIntake");
  const tProducts = useTranslations("Pipelines.products");
  const conv = deal.conversation;
  const conversationId = conv?.id ?? deal.conversation_id ?? null;

  const unread = conv?.unread_count ?? 0;
  const preview = conv?.last_message_text?.trim() || null;
  const timeLabel = formatCompactTime(conv?.last_message_at);
  const { chips, overflow } = formatProductChipsSummary(deal.products, 2);

  return (
    <div className="mt-2.5 space-y-2 border-t border-border/50 pt-2">
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {chips.map((label, idx) => (
            <span
              key={`${label}-${idx}`}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-foreground"
            >
              <Package className="h-2.5 w-2.5 shrink-0 text-primary" />
              <span className="truncate">{label}</span>
            </span>
          ))}
          {overflow > 0 && (
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              +{overflow}
            </span>
          )}
        </div>
      )}

      {preview && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <p className="min-w-0 flex-1 truncate">{preview}</p>
          {timeLabel && <span className="shrink-0 text-[10px] opacity-80">{timeLabel}</span>}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {conversationId && (
            <Link
              href={`/inbox?c=${conversationId}`}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
            >
              <MessageSquare className="h-3 w-3" />
              <span>{t("openChat")}</span>
            </Link>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(deal);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
            >
              <Pencil className="h-2.5 w-2.5" />
              <span>{tProducts("editCard")}</span>
            </button>
          )}
        </div>

        {unread > 0 && (
          <span
            title={t("unreadBadge", { count: unread })}
            className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-primary-foreground"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </div>
    </div>
  );
}
