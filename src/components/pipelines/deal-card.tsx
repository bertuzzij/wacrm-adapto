"use client";

import type { Deal, PipelineStage } from "@/types";
import { Calendar, Check, X } from "lucide-react";
import { formatCurrency } from "@/lib/currency";
import { useTranslations } from "next-intl";
import { DealCardActivity } from "@/adapto/pipeline-intake/deal-card-activity";

interface DealCardProps {
  deal: Deal;
  stage: PipelineStage | null;
  onEdit: (deal: Deal) => void;
  isOverlay?: boolean;
}

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function initials(name?: string, fallback?: string) {
  const source = (name || fallback || "?").trim();
  if (!source) return "?";
  return source.charAt(0).toUpperCase();
}

export function DealCard({ deal, stage, onEdit, isOverlay }: DealCardProps) {
  const t = useTranslations("Pipelines.card");
  const contactLabel = deal.contact?.name || deal.contact?.phone || t("noContact");
  const assigneeLabel = deal.assignee?.full_name || null;
  const showContactRow =
    contactLabel.trim().toLowerCase() !== deal.title.trim().toLowerCase();

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        // `onClick` still fires after a non-drag tap because the PointerSensor
        // requires 5px movement before it counts as a drag.
        if (isOverlay) return;
        e.stopPropagation();
        onEdit(deal);
      }}
      onKeyDown={(e) => {
        if (isOverlay) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onEdit(deal);
        }
      }}
      className={`group relative w-full cursor-pointer rounded-lg border border-border/50 bg-muted/70 py-2 pl-3 pr-2.5 text-left shadow-sm transition-all ${
        isOverlay
          ? "shadow-xl"
          : "hover:-translate-y-0.5 hover:border-border hover:bg-muted hover:shadow-md"
      }`}
    >
      {/* 3px left accent bar using stage color */}
      <span
        aria-hidden
        className="absolute left-0 top-0 h-full w-1 rounded-l-lg"
        style={{ backgroundColor: stage?.color ?? "#94a3b8" }}
      />

      {/* Row 1: Title + Value + Status/Assignee */}
      <div className="flex items-center justify-between gap-2">
        <h4 className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-tight text-foreground">
          {deal.title}
        </h4>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="text-xs font-bold text-primary tabular-nums">
            {formatCurrency(deal.value, deal.currency)}
          </span>
          {deal.status === "won" && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary">
              <Check className="h-2.5 w-2.5" />
              {t("won")}
            </span>
          )}
          {deal.status === "lost" && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-red-400">
              <X className="h-2.5 w-2.5" />
              {t("lost")}
            </span>
          )}
          {assigneeLabel && (
            <span
              title={assigneeLabel}
              className="flex h-4 w-4 items-center justify-center rounded-full bg-primary/15 text-[9px] font-semibold text-primary"
            >
              {initials(assigneeLabel)}
            </span>
          )}
        </div>
      </div>

      {/* Row 2 (optional): Contact name (only when different from title) + close date */}
      {(showContactRow || deal.expected_close_date) && (
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          {showContactRow ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-background/70 text-[9px] font-semibold text-foreground">
                {initials(deal.contact?.name, deal.contact?.phone)}
              </span>
              <span className="truncate">{contactLabel}</span>
            </div>
          ) : (
            <span />
          )}
          {deal.expected_close_date && (
            <span className="flex shrink-0 items-center gap-1 text-[10px]">
              <Calendar className="h-2.5 w-2.5" />
              {formatDate(deal.expected_close_date)}
            </span>
          )}
        </div>
      )}

      <DealCardActivity deal={deal} onEdit={isOverlay ? undefined : onEdit} />
    </div>
  );
}
