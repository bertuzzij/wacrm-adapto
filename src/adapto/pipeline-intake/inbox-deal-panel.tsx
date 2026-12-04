"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { formatCurrency } from "@/lib/currency";
import { buildAutoDealTitle, resolveInitialStageId } from "./rules";
import { computeLineTotal } from "@/adapto/pipeline-products/rules";
import type {
  Contact,
  Deal,
  DealProduct,
  DealStatus,
  Pipeline,
  PipelineStage,
  Product,
} from "@/types";
import {
  Check,
  DollarSign,
  ExternalLink,
  Loader2,
  Minus,
  Package,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

interface InboxDealPanelProps {
  contact: Contact;
  deals: Deal[];
  onDealsChanged: () => void;
}

export function InboxDealPanel({
  contact,
  deals,
  onDealsChanged,
}: InboxDealPanelProps) {
  const tSidebar = useTranslations("Inbox.sidebar");
  const tPanel = useTranslations("Inbox.sidebar.dealPanel");
  const tProducts = useTranslations("Pipelines.products");
  const { accountId, defaultCurrency } = useAuth();
  const canEditDeals = useCan("send-messages");

  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [stagesByPipeline, setStagesByPipeline] = useState<
    Record<string, PipelineStage[]>
  >({});
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [busyDealId, setBusyDealId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [localStages, setLocalStages] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const supabase = createClient();

    (async () => {
      const [pipeRes, catalogRes] = await Promise.all([
        supabase
          .from("pipelines")
          .select("*")
          .order("created_at", { ascending: true }),
        supabase
          .from("products")
          .select("*")
          .eq("account_id", accountId)
          .eq("active", true)
          .order("name", { ascending: true }),
      ]);
      if (cancelled) return;

      setCatalog((catalogRes.data ?? []) as Product[]);

      const pipes = (pipeRes.data ?? []) as Pipeline[];
      setPipelines(pipes);

      if (pipes.length === 0) {
        setStagesByPipeline({});
        return;
      }

      const { data: stageRows } = await supabase
        .from("pipeline_stages")
        .select("*")
        .in(
          "pipeline_id",
          pipes.map((p) => p.id),
        )
        .order("position", { ascending: true });
      if (cancelled || !stageRows) return;

      const grouped: Record<string, PipelineStage[]> = {};
      for (const st of stageRows as PipelineStage[]) {
        if (!grouped[st.pipeline_id]) grouped[st.pipeline_id] = [];
        grouped[st.pipeline_id].push(st);
      }
      setStagesByPipeline(grouped);
    })();

    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const defaultPipeline = useMemo(() => {
    return (
      pipelines.find((p) => p.auto_intake_enabled) ?? pipelines[0] ?? null
    );
  }, [pipelines]);

  async function handleStageChange(deal: Deal, newStageId: string) {
    if (!canEditDeals || newStageId === deal.stage_id) return;
    setLocalStages((prev) => ({ ...prev, [deal.id]: newStageId }));
    setBusyDealId(deal.id);

    const supabase = createClient();
    const { error } = await supabase
      .from("deals")
      .update({ stage_id: newStageId, updated_at: new Date().toISOString() })
      .eq("id", deal.id);

    setBusyDealId(null);
    if (error) {
      setLocalStages((prev) => {
        const copy = { ...prev };
        delete copy[deal.id];
        return copy;
      });
      toast.error(tPanel("stageUpdateFailed"));
      return;
    }

    toast.success(tPanel("stageUpdated"));
    onDealsChanged();
  }

  async function handleStatusChange(deal: Deal, status: DealStatus) {
    if (!canEditDeals) return;
    setBusyDealId(deal.id);
    const supabase = createClient();
    const { error } = await supabase
      .from("deals")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", deal.id);
    setBusyDealId(null);

    if (error) {
      toast.error(tPanel("statusUpdateFailed"));
      return;
    }

    toast.success(tPanel("statusUpdated"));
    onDealsChanged();
  }

  async function handleAddProductToDeal(deal: Deal, productId: string) {
    if (!canEditDeals || !accountId || !productId) return;
    const product = catalog.find((p) => p.id === productId);
    if (!product) return;

    setBusyDealId(deal.id);
    const supabase = createClient();
    const existing = (deal.products ?? []).find(
      (line) => line.product_id === product.id,
    );

    const { error } = existing
      ? await supabase
          .from("deal_products")
          .update({ quantity: Number(existing.quantity || 1) + 1 })
          .eq("id", existing.id)
      : await supabase.from("deal_products").insert({
          account_id: accountId,
          deal_id: deal.id,
          product_id: product.id,
          product_name: product.name,
          quantity: 1,
          unit_price: Number(product.unit_price || 0),
        });

    setBusyDealId(null);
    if (error) {
      toast.error(tProducts("saveFailed"));
      return;
    }
    toast.success(tPanel("productAdded"));
    onDealsChanged();
  }

  async function handleUpdateProductQty(
    deal: Deal,
    line: DealProduct,
    delta: number,
  ) {
    if (!canEditDeals) return;
    const nextQty = Number(line.quantity || 1) + delta;
    setBusyDealId(deal.id);
    const supabase = createClient();

    const { error } =
      nextQty <= 0
        ? await supabase.from("deal_products").delete().eq("id", line.id)
        : await supabase
            .from("deal_products")
            .update({ quantity: nextQty })
            .eq("id", line.id);

    setBusyDealId(null);
    if (error) {
      toast.error(tProducts("saveFailed"));
      return;
    }
    onDealsChanged();
  }

  async function handleQuickCreateDeal() {
    if (!canEditDeals || !accountId || !defaultPipeline) return;
    const stages = stagesByPipeline[defaultPipeline.id] ?? [];
    const initialStageId = resolveInitialStageId(defaultPipeline, stages);
    if (!initialStageId) {
      toast.error(tPanel("noStageAvailable"));
      return;
    }

    setCreating(true);
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const userId = session?.user?.id;
    if (!userId) {
      setCreating(false);
      return;
    }

    const { data: conv } = await supabase
      .from("conversations")
      .select("id")
      .eq("contact_id", contact.id)
      .order("last_message_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const { error } = await supabase.from("deals").insert({
      account_id: accountId,
      user_id: userId,
      pipeline_id: defaultPipeline.id,
      stage_id: initialStageId,
      contact_id: contact.id,
      conversation_id: (conv as { id?: string } | null)?.id ?? null,
      title: buildAutoDealTitle({
        name: contact.name,
        waUsername: contact.wa_username,
        phone: contact.phone,
      }),
      value: 0,
      currency: defaultCurrency,
      status: "open",
    });

    setCreating(false);
    if (error) {
      toast.error(tPanel("createFailed"));
      return;
    }

    toast.success(tPanel("created"));
    onDealsChanged();
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <DollarSign className="h-3 w-3" />
          <span>{tSidebar("deals")}</span>
        </div>
        <div className="flex items-center gap-1">
          {canEditDeals && defaultPipeline && (
            <button
              type="button"
              onClick={handleQuickCreateDeal}
              disabled={creating}
              title={tPanel("addToPipeline")}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 disabled:opacity-50"
            >
              {creating ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Plus className="h-3 w-3" />
              )}
              <span>{tPanel("addShort")}</span>
            </button>
          )}
          <Link
            href="/pipelines"
            title={tPanel("openPipelines")}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      </div>

      <div className="mt-2 space-y-2">
        {deals.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">
            {tSidebar("noDeals")}
          </p>
        ) : (
          deals.map((deal) => {
            const stages = stagesByPipeline[deal.pipeline_id] ?? [];
            const currentStageId = localStages[deal.id] ?? deal.stage_id;
            const currentStage =
              stages.find((s) => s.id === currentStageId) ?? deal.stage;
            const isBusy = busyDealId === deal.id;
            const status = deal.status ?? "open";
            const currency = deal.currency ?? defaultCurrency;
            const dealProducts = deal.products ?? [];

            return (
              <div
                key={deal.id}
                className="space-y-2 rounded-lg border border-border/60 bg-muted/80 px-3 py-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {deal.title}
                  </p>
                  <span className="shrink-0 text-xs font-semibold text-primary tabular-nums">
                    {formatCurrency(deal.value, currency)}
                  </span>
                </div>

                {stages.length > 0 && canEditDeals ? (
                  <div className="flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{
                        backgroundColor: currentStage?.color ?? "#94a3b8",
                      }}
                    />
                    <select
                      aria-label={tPanel("stageSelectLabel")}
                      value={currentStageId}
                      disabled={isBusy}
                      onChange={(e) => handleStageChange(deal, e.target.value)}
                      className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary disabled:opacity-60"
                    >
                      {stages.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  currentStage && (
                    <span
                      className="inline-block rounded-full px-1.5 py-0.5 text-[10px]"
                      style={{
                        backgroundColor: `${currentStage.color}20`,
                        color: currentStage.color,
                      }}
                    >
                      {currentStage.name}
                    </span>
                  )
                )}

                {/* Linked products */}
                {(dealProducts.length > 0 || (canEditDeals && catalog.length > 0)) && (
                  <div className="space-y-1.5 border-t border-border/50 pt-2">
                    {dealProducts.map((line) => (
                      <div
                        key={line.id}
                        className="flex items-center justify-between gap-1.5 text-[11px]"
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-1 truncate text-foreground">
                          <Package className="h-3 w-3 shrink-0 text-primary" />
                          <span className="truncate">{line.product_name}</span>
                        </span>
                        {canEditDeals ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateProductQty(deal, line, -1)}
                              className="rounded border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                              aria-label={tProducts("removeLine")}
                            >
                              {Number(line.quantity) <= 1 ? (
                                <Trash2 className="h-2.5 w-2.5 text-red-400" />
                              ) : (
                                <Minus className="h-2.5 w-2.5" />
                              )}
                            </button>
                            <span className="min-w-4 text-center text-[10px] font-medium tabular-nums">
                              {Number(line.quantity)}
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateProductQty(deal, line, 1)}
                              className="rounded border border-border bg-background p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                              aria-label={tProducts("addLine")}
                            >
                              <Plus className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="shrink-0 text-muted-foreground tabular-nums">
                            {Number(line.quantity)}x ·{" "}
                            {formatCurrency(
                              computeLineTotal(line.quantity, line.unit_price),
                              currency,
                            )}
                          </span>
                        )}
                      </div>
                    ))}

                    {canEditDeals && catalog.length > 0 && (
                      <select
                        value=""
                        disabled={isBusy}
                        onChange={(e) => {
                          if (e.target.value) {
                            handleAddProductToDeal(deal, e.target.value);
                          }
                        }}
                        className="h-7 w-full rounded-md border border-dashed border-border bg-background/70 px-2 text-[11px] text-muted-foreground outline-none focus:border-primary disabled:opacity-50"
                      >
                        <option value="">{tPanel("addProductPlaceholder")}</option>
                        {catalog.map((p) => (
                          <option key={p.id} value={p.id}>
                            + {p.name} ({formatCurrency(Number(p.unit_price || 0), currency)})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                {canEditDeals && (
                  <div className="flex items-center justify-between gap-1.5 pt-0.5">
                    {status === "open" ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleStatusChange(deal, "won")}
                          className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          <span>{tPanel("won")}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleStatusChange(deal, "lost")}
                          className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50"
                        >
                          <X className="h-3 w-3" />
                          <span>{tPanel("lost")}</span>
                        </button>
                      </>
                    ) : (
                      <div className="flex w-full items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            status === "won"
                              ? "bg-primary/15 text-primary"
                              : "bg-red-500/15 text-red-400"
                          }`}
                        >
                          {status === "won" ? tPanel("won") : tPanel("lost")}
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleStatusChange(deal, "open")}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>{tPanel("reopen")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
