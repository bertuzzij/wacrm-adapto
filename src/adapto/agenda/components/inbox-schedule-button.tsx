"use client";

import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { GatedButton } from "@/components/ui/gated-button";
import { useTranslations } from "next-intl";
import {
  ScheduleMessageDialog,
  type ScheduleMessageInitialDraft,
} from "./schedule-message-dialog";

interface InboxScheduleButtonProps {
  conversationId: string;
  readOnly: boolean;
  disabled?: boolean;
  /** Rascunho atual do compositor (texto ou anexo único staged). */
  draft?: ScheduleMessageInitialDraft | null;
  /** Chamado após salvar com sucesso para o compositor limpar o rascunho sem GC. */
  onScheduled?: () => void;
  className?: string;
}

export function InboxScheduleButton({
  conversationId,
  readOnly,
  disabled = false,
  draft,
  onScheduled,
  className,
}: InboxScheduleButtonProps) {
  const tGate = useTranslations("GatedButton");
  const [open, setOpen] = useState(false);

  return (
    <>
      <GatedButton
        type="button"
        variant="ghost"
        size="sm"
        canAct={!readOnly}
        gateReason={tGate("reasons.sendMessages")}
        disabled={disabled}
        title={readOnly ? undefined : "Agendar envio desta mensagem"}
        aria-label="Agendar mensagem"
        onClick={() => setOpen(true)}
        className={
          className ??
          "h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary"
        }
      >
        <CalendarClock className="h-4 w-4" />
      </GatedButton>

      <ScheduleMessageDialog
        open={open}
        onOpenChange={setOpen}
        lockedConversationId={conversationId}
        initialDraft={draft}
        onSaved={() => {
          onScheduled?.();
        }}
      />
    </>
  );
}
