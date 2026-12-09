"use client";

/**
 * "Send a flow" picker for the inbox composer.
 *
 * Lists the account's runnable flows (active, and not
 * `first_inbound_message` — see `startManualFlowRun` for why the
 * welcome flow is excluded) and fires the chosen one on the open
 * conversation via `POST /api/flows/[id]/run`.
 *
 * Deliberately modelled on `QuickReplyPicker`: same dialog shell, same
 * empty state, same "list → click → close". The difference is what
 * happens on click — a quick reply fills the composer, a flow sends
 * immediately and the agent watches it in the thread.
 *
 * No optimistic bubble: the flow's messages arrive through Realtime
 * like any other bot send, so the thread shows them as they land
 * instead of showing a phantom first.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Workflow } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface RunnableFlow {
  id: string;
  name: string;
  description: string | null;
  trigger_type: string;
  status: "draft" | "active" | "archived";
  entry_node_id: string | null;
}

interface FlowRunPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  /** Fired after a run was accepted, so the host can refetch if it wants. */
  onStarted?: () => void;
}

export function FlowRunPicker({
  open,
  onOpenChange,
  conversationId,
  onStarted,
}: FlowRunPickerProps) {
  const t = useTranslations("Inbox.composer");
  const [flows, setFlows] = useState<RunnableFlow[]>([]);
  const [loading, setLoading] = useState(false);
  const [startingId, setStartingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch("/api/flows", { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) {
          // Only what the engine will actually accept. Filtering here
          // (instead of showing everything and failing on click) means
          // the list is a promise, not a menu of error dialogs.
          // Mirror `startManualFlowRun`'s guards exactly, so every row
          // here is a row that will actually run. `keyword` flows are
          // included on purpose: a click is an explicit instruction to
          // run this flow now.
          const runnable = ((data.flows as RunnableFlow[]) ?? []).filter(
            (f) =>
              f.status === "active" &&
              f.trigger_type !== "first_inbound_message" &&
              Boolean(f.entry_node_id),
          );
          setFlows(runnable);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const start = useCallback(
    async (flow: RunnableFlow) => {
      if (startingId) return;
      setStartingId(flow.id);
      try {
        const res = await fetch(`/api/flows/${flow.id}/run`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The route derives the contact from the conversation — see
          // its doc comment. One input, one ground truth.
          body: JSON.stringify({ conversation_id: conversationId }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 409) {
          toast.error(t("flowAlreadyRunning"));
          return;
        }
        if (!res.ok) {
          toast.error((data.error as string) || t("flowStartFailed"));
          return;
        }
        toast.success(t("flowStarted", { name: flow.name }));
        onOpenChange(false);
        onStarted?.();
      } catch {
        toast.error(t("flowStartFailed"));
      } finally {
        setStartingId(null);
      }
    },
    [conversationId, onOpenChange, onStarted, startingId, t],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(85dvh,600px)] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("runFlow")}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : flows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("runFlowEmpty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {flows.map((flow) => {
                const busy = startingId === flow.id;
                return (
                  <li key={flow.id}>
                    <button
                      type="button"
                      onClick={() => void start(flow)}
                      disabled={startingId !== null}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-md border border-border bg-muted/40 p-2.5 text-left",
                        "hover:border-primary/50 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60",
                      )}
                    >
                      {busy ? (
                        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" />
                      ) : (
                        <Workflow className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          {flow.name}
                        </span>
                        {flow.description ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {flow.description}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
