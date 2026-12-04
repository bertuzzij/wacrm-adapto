import type { Deal, DealProduct } from '@/types';

export interface ProductLineLike {
  product_name: string;
  quantity: number;
  unit_price: number;
}

/**
 * Computes a single line item total rounded to 2 decimal places.
 * Negative or non-finite inputs safely coerce to 0.
 */
export function computeLineTotal(quantity: number, unitPrice: number): number {
  const q = Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
  const p = Number.isFinite(unitPrice) && unitPrice >= 0 ? unitPrice : 0;
  return Math.round(q * p * 100) / 100;
}

/**
 * Computes the total value of a deal from its linked products.
 */
export function computeDealProductsTotal(
  items: readonly Pick<ProductLineLike, 'quantity' | 'unit_price'>[],
): number {
  const sum = items.reduce(
    (acc, item) => acc + computeLineTotal(Number(item.quantity), Number(item.unit_price)),
    0,
  );
  return Math.round(sum * 100) / 100;
}

/**
 * Formats a concise chip summary for Kanban deal cards:
 * returns up to `maxVisible` chip labels plus the overflow count.
 */
export function formatProductChipsSummary(
  items: readonly Pick<DealProduct, 'product_name' | 'quantity'>[] | undefined | null,
  maxVisible = 2,
): { chips: string[]; overflow: number } {
  if (!items || items.length === 0) return { chips: [], overflow: 0 };
  const visible = items.slice(0, Math.max(0, maxVisible)).map((item) => {
    const qty = Number(item.quantity || 1);
    const qtyLabel = Number.isInteger(qty) ? `${qty}x` : `${qty}x`;
    return `${qtyLabel} ${item.product_name}`;
  });
  return {
    chips: visible,
    overflow: Math.max(0, items.length - visible.length),
  };
}

/**
 * Computes both count and total revenue for deals marked `won` in the
 * calendar month of `referenceDate` (defaults to now).
 */
export function computeWonRevenueThisMonth(
  deals: readonly Pick<Deal, 'status' | 'value' | 'updated_at' | 'created_at'>[],
  referenceDate: Date = new Date(),
): { count: number; totalValue: number } {
  const monthStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    1,
  );
  let count = 0;
  let total = 0;

  for (const deal of deals) {
    if (deal.status !== 'won') continue;
    const ts = deal.updated_at ?? deal.created_at;
    if (!ts || new Date(ts) < monthStart) continue;
    count += 1;
    total += Number(deal.value || 0);
  }

  return {
    count,
    totalValue: Math.round(total * 100) / 100,
  };
}

/**
 * Computes count and total value of open deals that already have linked
 * products or a positive value, awaiting conversion ("Aguardando ganho").
 */
export function computePendingWinDeals(
  deals: readonly Pick<Deal, 'status' | 'value' | 'products'>[],
): { count: number; totalValue: number } {
  let count = 0;
  let total = 0;

  for (const deal of deals) {
    if (deal.status === 'won' || deal.status === 'lost') continue;
    const val = Number(deal.value || 0);
    const hasProducts = (deal.products?.length ?? 0) > 0;
    if (!hasProducts && val <= 0) continue;
    count += 1;
    total += val;
  }

  return {
    count,
    totalValue: Math.round(total * 100) / 100,
  };
}
