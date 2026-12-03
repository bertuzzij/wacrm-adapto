"use client";

import { useEffect } from "react";
import { Forward, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { MAX_FORWARD_MESSAGES } from "./rules";

interface ForwardSelectionBarProps {
  selectedCount: number;
  onCancel: () => void;
  onForward: () => void;
}

/**
 * Barra inferior que substitui o compositor enquanto o atendente seleciona
 * mensagens para encaminhar — mesma mecânica do WhatsApp Web/Desktop.
 */
export function ForwardSelectionBar({
  selectedCount,
  onCancel,
  onForward,
}: ForwardSelectionBarProps) {
  const t = useTranslations("Inbox.forward");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return (
    <div
      className="flex items-center justify-between gap-3 border-t border-border bg-card px-4 py-3"
      style={{
        paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))",
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onCancel}
          aria-label={t("cancelSelection")}
          title={t("cancelSelection")}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">
            {t("selectedCount", { count: selectedCount })}
          </p>
          {selectedCount >= MAX_FORWARD_MESSAGES && (
            <p className="text-[11px] text-muted-foreground">
              {t("maxMessagesHint", { max: MAX_FORWARD_MESSAGES })}
            </p>
          )}
        </div>
      </div>

      <Button
        size="sm"
        disabled={selectedCount === 0}
        onClick={onForward}
        className="shrink-0 gap-1.5"
      >
        <Forward className="h-4 w-4" />
        {t("forwardAction")}
      </Button>
    </div>
  );
}
