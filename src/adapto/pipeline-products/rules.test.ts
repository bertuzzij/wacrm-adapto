import { describe, expect, it } from 'vitest';
import {
  computeDealProductsTotal,
  computeLineTotal,
  computePendingWinDeals,
  computeWonRevenueThisMonth,
  formatProductChipsSummary,
} from './rules';

describe('computeLineTotal', () => {
  it('multiplies quantity and unitPrice with 2-decimal rounding', () => {
    expect(computeLineTotal(2, 1500)).toBe(3000);
    expect(computeLineTotal(3, 19.99)).toBe(59.97);
    expect(computeLineTotal(1.5, 33.33)).toBe(50);
  });

  it('guards against invalid or negative numbers', () => {
    expect(computeLineTotal(0, 100)).toBe(0);
    expect(computeLineTotal(-2, 100)).toBe(0);
    expect(computeLineTotal(2, -10)).toBe(0);
    expect(computeLineTotal(Number.NaN, 50)).toBe(0);
  });
});

describe('computeDealProductsTotal', () => {
  it('sums multiple product lines accurately', () => {
    expect(
      computeDealProductsTotal([
        { quantity: 1, unit_price: 1500 },
        { quantity: 2, unit_price: 250.5 },
      ]),
    ).toBe(2001);
  });

  it('returns 0 for empty list', () => {
    expect(computeDealProductsTotal([])).toBe(0);
  });
});

describe('formatProductChipsSummary', () => {
  it('returns up to maxVisible formatted chips and overflow count', () => {
    const items = [
      { product_name: 'Gestão de Secretárias', quantity: 1 },
      { product_name: 'Implantação', quantity: 2 },
      { product_name: 'Suporte VIP', quantity: 1 },
    ];
    expect(formatProductChipsSummary(items, 2)).toEqual({
      chips: ['1x Gestão de Secretárias', '2x Implantação'],
      overflow: 1,
    });
  });

  it('handles empty or null inputs', () => {
    expect(formatProductChipsSummary(null)).toEqual({ chips: [], overflow: 0 });
    expect(formatProductChipsSummary([])).toEqual({ chips: [], overflow: 0 });
  });
});

describe('computeWonRevenueThisMonth', () => {
  it('sums only won deals from the current calendar month', () => {
    const ref = new Date('2026-12-15T12:00:00Z');
    const deals = [
      { status: 'won' as const, value: 1500, updated_at: '2026-12-04T10:00:00Z', created_at: '2026-11-20T10:00:00Z' },
      { status: 'won' as const, value: 500.5, updated_at: '2026-12-02T10:00:00Z', created_at: '2026-12-02T10:00:00Z' },
      { status: 'won' as const, value: 9000, updated_at: '2026-11-28T10:00:00Z', created_at: '2026-11-01T10:00:00Z' },
      { status: 'open' as const, value: 3000, updated_at: '2026-12-04T10:00:00Z', created_at: '2026-12-04T10:00:00Z' },
      { status: 'lost' as const, value: 1200, updated_at: '2026-12-04T10:00:00Z', created_at: '2026-12-04T10:00:00Z' },
    ];

    expect(computeWonRevenueThisMonth(deals, ref)).toEqual({
      count: 2,
      totalValue: 2000.5,
    });
  });
});

describe('computePendingWinDeals', () => {
  it('counts and sums only open deals with products or positive value', () => {
    const deals = [
      {
        status: 'open' as const,
        value: 50,
        products: [{ id: '1', product_name: 'Teste', quantity: 1, unit_price: 50 }],
      },
      { status: 'open' as const, value: 120, products: [] },
      { status: 'open' as const, value: 0, products: [] },
      { status: 'won' as const, value: 50, products: [] },
      { status: 'lost' as const, value: 80, products: [] },
    ];

    expect(computePendingWinDeals(deals)).toEqual({
      count: 2,
      totalValue: 170,
    });
  });
});
