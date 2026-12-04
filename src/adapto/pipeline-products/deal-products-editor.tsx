"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { formatCurrency } from "@/lib/currency";
import { computeDealProductsTotal, computeLineTotal } from "./rules";
import type { DealProduct, Product } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Package, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

export interface DealProductDraft {
  /** Existing `deal_products.id`, or undefined for newly added lines. */
  id?: string;
  /** Local React key. */
  clientKey: string;
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit_price: number;
}

export function dealProductDraftsFrom(
  items: readonly DealProduct[] | undefined | null,
): DealProductDraft[] {
  return (items ?? []).map((item) => ({
    id: item.id,
    clientKey: item.id,
    product_id: item.product_id ?? null,
    product_name: item.product_name,
    quantity: Number(item.quantity || 1),
    unit_price: Number(item.unit_price || 0),
  }));
}

/**
 * Persists the deal's product lines cleanly (deleting removed rows, updating
 * existing rows, and inserting new rows). The Postgres trigger on
 * `deal_products` automatically recomputes `deals.value` afterwards.
 */
export async function syncDealProducts(
  supabase: SupabaseClient,
  args: {
    accountId: string;
    dealId: string;
    initialIds: readonly string[];
    items: readonly DealProductDraft[];
  },
): Promise<{ error: { message: string } | null }> {
  const { accountId, dealId, initialIds, items } = args;
  const keptIds = new Set(items.map((i) => i.id).filter(Boolean) as string[]);
  const removedIds = initialIds.filter((id) => !keptIds.has(id));

  if (removedIds.length > 0) {
    const { error } = await supabase
      .from("deal_products")
      .delete()
      .in("id", removedIds);
    if (error) return { error };
  }

  for (const item of items) {
    const quantity = Math.max(0.01, Number(item.quantity) || 1);
    const unit_price = Math.max(0, Number(item.unit_price) || 0);
    if (item.id) {
      const { error } = await supabase
        .from("deal_products")
        .update({
          product_name: item.product_name,
          quantity,
          unit_price,
        })
        .eq("id", item.id);
      if (error) return { error };
    } else {
      const { error } = await supabase.from("deal_products").insert({
        account_id: accountId,
        deal_id: dealId,
        product_id: item.product_id,
        product_name: item.product_name,
        quantity,
        unit_price,
      });
      if (error) return { error };
    }
  }

  return { error: null };
}

interface DealProductsEditorProps {
  open: boolean;
  currency: string;
  items: DealProductDraft[];
  onChange: (next: DealProductDraft[]) => void;
}

export function DealProductsEditor({
  open,
  currency,
  items,
  onChange,
}: DealProductsEditorProps) {
  const t = useTranslations("Pipelines.products");
  const { accountId } = useAuth();

  const [catalog, setCatalog] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [showQuickCreate, setShowQuickCreate] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPrice, setQuickPrice] = useState("");
  const [creatingProduct, setCreatingProduct] = useState(false);

  useEffect(() => {
    if (!open || !accountId) return;
    let cancelled = false;
    const supabase = createClient();

    (async () => {
      const { data } = await supabase
        .from("products")
        .select("*")
        .eq("account_id", accountId)
        .eq("active", true)
        .order("name", { ascending: true });
      if (cancelled) return;
      setCatalog((data ?? []) as Product[]);
    })();

    return () => {
      cancelled = true;
    };
  }, [open, accountId]);

  function handleAddFromCatalog() {
    const product = catalog.find((p) => p.id === selectedProductId);
    if (!product) return;

    const existingIdx = items.findIndex((i) => i.product_id === product.id);
    if (existingIdx >= 0) {
      const updated = [...items];
      updated[existingIdx] = {
        ...updated[existingIdx],
        quantity: Number(updated[existingIdx].quantity || 1) + 1,
      };
      onChange(updated);
    } else {
      onChange([
        ...items,
        {
          clientKey: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          product_id: product.id,
          product_name: product.name,
          quantity: 1,
          unit_price: Number(product.unit_price || 0),
        },
      ]);
    }
    setSelectedProductId("");
  }

  async function handleQuickCreate() {
    if (!accountId) return;
    const trimmed = quickName.trim();
    const parsedPrice = Number.parseFloat(quickPrice.replace(",", ".")) || 0;
    if (!trimmed) {
      toast.error(t("nameRequired"));
      return;
    }
    if (parsedPrice < 0) {
      toast.error(t("priceInvalid"));
      return;
    }

    setCreatingProduct(true);
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();

    const { data, error } = await supabase
      .from("products")
      .insert({
        account_id: accountId,
        user_id: session?.user?.id ?? null,
        name: trimmed,
        unit_price: Math.round(parsedPrice * 100) / 100,
        active: true,
      })
      .select("*")
      .single();

    setCreatingProduct(false);
    if (error || !data) {
      toast.error(t("saveFailed"));
      return;
    }

    const created = data as Product;
    setCatalog((prev) =>
      [...prev, created].sort((a, b) => a.name.localeCompare(b.name)),
    );
    onChange([
      ...items,
      {
        clientKey: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        product_id: created.id,
        product_name: created.name,
        quantity: 1,
        unit_price: Number(created.unit_price || 0),
      },
    ]);
    setQuickName("");
    setQuickPrice("");
    setShowQuickCreate(false);
    toast.success(t("created"));
  }

  const total = computeDealProductsTotal(items);

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <Label className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <Package className="h-3.5 w-3.5 text-primary" />
          <span>{t("dealProductsTitle")}</span>
        </Label>
        <button
          type="button"
          onClick={() => setShowQuickCreate((prev) => !prev)}
          className="text-[11px] font-medium text-primary hover:underline"
        >
          {showQuickCreate ? t("cancelEdit") : t("quickCreateLink")}
        </button>
      </div>

      {showQuickCreate ? (
        <div className="space-y-2 rounded-md border border-border bg-background/60 p-2.5">
          <div className="grid grid-cols-[1fr_96px] gap-2">
            <Input
              value={quickName}
              onChange={(e) => setQuickName(e.target.value)}
              placeholder={t("namePlaceholder")}
              className="h-8 border-border bg-muted text-xs text-foreground"
            />
            <Input
              type="number"
              min="0"
              step="0.01"
              value={quickPrice}
              onChange={(e) => setQuickPrice(e.target.value)}
              placeholder="0,00"
              className="h-8 border-border bg-muted text-xs text-foreground"
            />
          </div>
          <Button
            type="button"
            size="sm"
            disabled={creatingProduct || !quickName.trim()}
            onClick={handleQuickCreate}
            className="h-7 w-full bg-primary text-xs text-primary-foreground hover:bg-primary/90"
          >
            {creatingProduct ? (
              <Loader2 className="mr-1 h-3 w-3 animate-spin" />
            ) : (
              <Plus className="mr-1 h-3 w-3" />
            )}
            {t("quickCreateSave")}
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <select
            value={selectedProductId}
            onChange={(e) => setSelectedProductId(e.target.value)}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-muted px-2 text-xs text-foreground outline-none focus:border-primary"
          >
            <option value="">
              {catalog.length === 0 ? t("noCatalogProducts") : t("selectProduct")}
            </option>
            {catalog.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {formatCurrency(Number(p.unit_price || 0), currency)}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!selectedProductId}
            onClick={handleAddFromCatalog}
            className="h-8 shrink-0 border-border bg-transparent px-2.5 text-xs text-foreground hover:bg-muted"
          >
            <Plus className="mr-1 h-3 w-3" />
            {t("addLine")}
          </Button>
        </div>
      )}

      {items.length > 0 && (
        <div className="space-y-2 pt-1">
          {items.map((item, idx) => (
            <div
              key={item.clientKey}
              className="space-y-1.5 rounded-md border border-border/70 bg-background/60 p-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-foreground">
                  {item.product_name}
                </span>
                <button
                  type="button"
                  onClick={() => onChange(items.filter((_, i) => i !== idx))}
                  className="rounded p-1 text-muted-foreground hover:bg-red-500/10 hover:text-red-400"
                  aria-label={t("removeLine")}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              <div className="grid grid-cols-[68px_1fr_auto] items-center gap-2">
                <Input
                  type="number"
                  min="0.01"
                  step="1"
                  value={item.quantity}
                  onChange={(e) => {
                    const qty = Math.max(0.01, Number.parseFloat(e.target.value) || 1);
                    const next = [...items];
                    next[idx] = { ...next[idx], quantity: qty };
                    onChange(next);
                  }}
                  aria-label={t("qtyLabel")}
                  className="h-7 border-border bg-muted px-2 text-xs text-foreground"
                />
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={item.unit_price}
                  onChange={(e) => {
                    const price = Math.max(0, Number.parseFloat(e.target.value) || 0);
                    const next = [...items];
                    next[idx] = { ...next[idx], unit_price: price };
                    onChange(next);
                  }}
                  aria-label={t("priceLabel")}
                  className="h-7 border-border bg-muted px-2 text-xs text-foreground"
                />
                <span className="text-xs font-semibold text-primary tabular-nums">
                  {formatCurrency(
                    computeLineTotal(item.quantity, item.unit_price),
                    currency,
                  )}
                </span>
              </div>
            </div>
          ))}

          <div className="flex items-center justify-between border-t border-border/60 pt-2 text-xs">
            <span className="text-muted-foreground">{t("productsTotal")}</span>
            <span className="font-bold text-primary tabular-nums">
              {formatCurrency(total, currency)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
