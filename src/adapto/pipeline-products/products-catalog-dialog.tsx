"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { formatCurrency } from "@/lib/currency";
import type { Product } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Loader2,
  Package,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

interface ProductsCatalogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCatalogChanged?: () => void;
}

export function ProductsCatalogDialog({
  open,
  onOpenChange,
  onCatalogChanged,
}: ProductsCatalogDialogProps) {
  const t = useTranslations("Pipelines.products");
  const { accountId, defaultCurrency } = useAuth();
  const canEdit = useCan("send-messages");

  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");

  // Create / edit form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadProducts = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    const supabase = createClient();
    const { data, error } = await supabase
      .from("products")
      .select("*")
      .eq("account_id", accountId)
      .order("active", { ascending: false })
      .order("name", { ascending: true });
    setLoading(false);
    if (error) {
      toast.error(t("loadFailed"));
      return;
    }
    setProducts((data ?? []) as Product[]);
  }, [accountId, t]);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadProducts();
  }, [open, loadProducts]);

  function resetForm() {
    setEditingId(null);
    setName("");
    setPrice("");
    setDescription("");
  }

  function startEdit(product: Product) {
    setEditingId(product.id);
    setName(product.name);
    setPrice(String(product.unit_price ?? 0));
    setDescription(product.description ?? "");
  }

  async function handleSave() {
    if (!canEdit || !accountId) return;
    const trimmedName = name.trim();
    const parsedPrice = Number.parseFloat(price.replace(",", "."));
    if (!trimmedName) {
      toast.error(t("nameRequired"));
      return;
    }
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      toast.error(t("priceInvalid"));
      return;
    }

    setSaving(true);
    const supabase = createClient();

    if (editingId) {
      const { error } = await supabase
        .from("products")
        .update({
          name: trimmedName,
          unit_price: Math.round(parsedPrice * 100) / 100,
          description: description.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", editingId);
      setSaving(false);
      if (error) {
        toast.error(t("saveFailed"));
        return;
      }
      toast.success(t("updated"));
    } else {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const { error } = await supabase.from("products").insert({
        account_id: accountId,
        user_id: session?.user?.id ?? null,
        name: trimmedName,
        unit_price: Math.round(parsedPrice * 100) / 100,
        description: description.trim() || null,
        active: true,
      });
      setSaving(false);
      if (error) {
        toast.error(t("saveFailed"));
        return;
      }
      toast.success(t("created"));
    }

    resetForm();
    await loadProducts();
    onCatalogChanged?.();
  }

  async function handleToggleActive(product: Product) {
    if (!canEdit) return;
    setBusyId(product.id);
    const supabase = createClient();
    const { error } = await supabase
      .from("products")
      .update({
        active: !product.active,
        updated_at: new Date().toISOString(),
      })
      .eq("id", product.id);
    setBusyId(null);
    if (error) {
      toast.error(t("saveFailed"));
      return;
    }
    await loadProducts();
    onCatalogChanged?.();
  }

  async function handleDelete(product: Product) {
    if (!canEdit) return;
    setBusyId(product.id);
    const supabase = createClient();
    const { error } = await supabase
      .from("products")
      .delete()
      .eq("id", product.id);
    setBusyId(null);
    if (error) {
      toast.error(t("deleteFailed"));
      return;
    }
    if (editingId === product.id) resetForm();
    toast.success(t("deleted"));
    await loadProducts();
    onCatalogChanged?.();
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.description ?? "").toLowerCase().includes(q),
    );
  }, [products, search]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto border-border bg-popover sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-popover-foreground">
            <Package className="h-4 w-4 text-primary" />
            <span>{t("catalogTitle")}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {canEdit && (
            <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {editingId ? t("editProduct") : t("newProduct")}
              </p>
              <div className="grid gap-2 sm:grid-cols-[1fr_130px]">
                <div className="grid gap-1">
                  <Label className="text-xs text-muted-foreground">
                    {t("nameLabel")}
                  </Label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("namePlaceholder")}
                    className="h-9 border-border bg-background text-sm text-foreground"
                  />
                </div>
                <div className="grid gap-1">
                  <Label className="text-xs text-muted-foreground">
                    {t("priceLabel")} ({defaultCurrency})
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    placeholder="0,00"
                    className="h-9 border-border bg-background text-sm text-foreground"
                  />
                </div>
              </div>
              <div className="grid gap-1">
                <Label className="text-xs text-muted-foreground">
                  {t("descriptionLabel")}
                </Label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("descriptionPlaceholder")}
                  className="h-9 border-border bg-background text-sm text-foreground"
                />
              </div>
              <div className="flex justify-end gap-2">
                {editingId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={resetForm}
                    className="border-border bg-transparent text-muted-foreground hover:bg-muted"
                  >
                    {t("cancelEdit")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={saving || !name.trim()}
                  onClick={handleSave}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  {saving ? (
                    <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="mr-1 h-3.5 w-3.5" />
                  )}
                  {editingId ? t("saveProduct") : t("addProduct")}
                </Button>
              </div>
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("searchPlaceholder")}
              className="h-9 border-border bg-muted pl-8 text-sm text-foreground"
            />
          </div>

          <div className="space-y-2">
            {loading ? (
              <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("loading")}
              </div>
            ) : filtered.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                {t("emptyCatalog")}
              </div>
            ) : (
              filtered.map((product) => (
                <div
                  key={product.id}
                  className={`flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5 ${
                    product.active ? "bg-muted/50" : "bg-muted/20 opacity-60"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium text-foreground">
                        {product.name}
                      </p>
                      {!product.active && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t("inactive")}
                        </span>
                      )}
                    </div>
                    {product.description && (
                      <p className="truncate text-xs text-muted-foreground">
                        {product.description}
                      </p>
                    )}
                  </div>
                  <span className="shrink-0 text-sm font-semibold text-primary tabular-nums">
                    {formatCurrency(Number(product.unit_price || 0), defaultCurrency)}
                  </span>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busyId === product.id}
                        onClick={() => handleToggleActive(product)}
                        className="rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        {product.active ? t("deactivate") : t("activate")}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === product.id}
                        onClick={() => startEdit(product)}
                        title={t("editProduct")}
                        className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === product.id}
                        onClick={() => handleDelete(product)}
                        title={t("deleteProduct")}
                        className="rounded p-1.5 text-muted-foreground hover:bg-red-500/10 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
