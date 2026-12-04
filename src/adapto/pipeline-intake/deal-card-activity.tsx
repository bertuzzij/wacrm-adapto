"use client";

import Link from "next/link";
import type { Deal } from "@/types";
import { MessageSquare } from "lucide-react";
import { useTranslations } from "next-intl";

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

export function DealCardActivity({ deal }: { deal: Deal }) {
  const t = useTranslations("Pipelines.autoIntake");
  const conv = deal.conversation;
  const conversationId = conv?.id ?? deal.conversation_id ?? null;

  if (!conversationId) return null;

  const unread = conv?.unread_count ?? 0;
  const preview = conv?.last_message_text?.trim() || null;
  const timeLabel = formatCompactTime(conv?.last_message_at);

  return (
    <div className="mt-2.5 space-y-1.5 border-t border-border/50 pt-2">
      {preview && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <p className="min-w-0 flex-1 truncate">{preview}</p>
          {timeLabel && <span className="shrink-0 text-[10px] opacity-80">{timeLabel}</span>}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <Link
          href={`/inbox?c=${conversationId}`}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
        >
          <MessageSquare className="h-3 w-3" />
          <span>{t("openChat")}</span>
        </Link>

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
