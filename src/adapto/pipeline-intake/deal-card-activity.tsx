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
    <div className="mt-1.5 space-y-1 border-t border-border/40 pt-1.5">
      {preview && (
        <div className="flex items-center justify-between gap-2 text-[11px] leading-tight text-muted-foreground">
          <p className="min-w-0 flex-1 truncate">{preview}</p>
          {timeLabel && <span className="shrink-0 text-[10px] opacity-75">{timeLabel}</span>}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {chips.map((label, idx) => (
            <span
              key={`${label}-${idx}`}
              className="inline-flex max-w-[140px] items-center gap-1 rounded border border-border/60 bg-background/70 px-1.5 py-0.5 text-[10px] font-medium leading-none text-foreground"
            >
              <Package className="h-2.5 w-2.5 shrink-0 text-primary" />
              <span className="truncate">{label}</span>
            </span>
          ))}
          {overflow > 0 && (
            <span className="rounded bg-background/70 px-1 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
              +{overflow}
            </span>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {unread > 0 && (
            <span
              title={t("unreadBadge", { count: unread })}
              className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 py-0.5 text-[10px] font-bold leading-none text-primary-foreground"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
          {conversationId && (
            <Link
              href={`/inbox?c=${conversationId}`}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary transition-colors hover:bg-primary/20"
            >
              <MessageSquare className="h-2.5 w-2.5" />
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
              className="inline-flex items-center gap-1 rounded border border-border/60 bg-background/60 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
            >
              <Pencil className="h-2.5 w-2.5" />
              <span>{tProducts("editCard")}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
