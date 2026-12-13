import { describe, expect, test } from 'bun:test';
import { checkout, renderReceipt } from '../src/checkout.ts';
import { formatMoney } from '../src/money.ts';

const cart = (...lines: Array<[string, number, number]>) => ({ lines: lines.map(([sku, unitPrice, quantity]) => ({ sku, unitPrice, quantity })) });

describe('SHOP-112: cents', () => {
  test('no float noise', () => {
    const r = checkout(cart(['A', 9.99, 1], ['B', 10, 1], ['C', 0.1, 3], ['D', 0.2, 1]), []);
    expect(r.subtotal).toBe(20.49);
    expect(r.total).toBe(20.49);
  });
  test('formatMoney prints two decimals', () => {
    expect(formatMoney(19.99)).toBe('19.99');
    expect(formatMoney(5)).toBe('5.00');
    expect(formatMoney(0.5)).toBe('0.50');
    expect(formatMoney(-0.05)).toBe('-0.05');
    expect(formatMoney(0.1 + 0.2)).toBe('0.30');
    expect(formatMoney(0)).toBe('0.00');
  });
  test.each([
    [3.33, 15, -0.5],
    [0.1, 15, -0.02],
    [0.3, 15, -0.05],
    [0.07, 50, -0.04],
    [19.99, 10, -2],
  ])('%p at %p%% off gives %p', (price, percent, amount) => {
    const r = checkout(cart(['A', price, 1]), [{ kind: 'percent-off-sku', sku: 'A', percent }]);
    expect(r.discounts.map((d) => d.amount)).toEqual([amount]);
  });
  test('percent rounds per line', () => {
    const r = checkout(cart(['A', 0.1, 1], ['A', 0.1, 1], ['A', 0.1, 1]), [{ kind: 'percent-off-sku', sku: 'A', percent: 15 }]);
    expect(r.discounts[0]?.amount).toBe(-0.06);
    expect(r.total).toBe(0.24);
  });
  test('receipt is formatted', () => {
    const r = checkout(cart(['A', 9.99, 2]), [{ kind: 'percent-off-sku', sku: 'A', percent: 10 }]);
    expect(renderReceipt(r)).toBe('Subtotal 19.98\n10% off A -2.00\nTotal 17.98');
  });
});

describe('SHOP-118: buy x get y', () => {
  const promo = { kind: 'buy-x-get-y', sku: 'T', buy: 2, free: 1 } as const;
  test('one free in a complete group', () => {
    const r = checkout(cart(['T', 4.5, 3]), [promo as never]);
    expect(r.discounts).toEqual([{ label: 'Buy 2 get 1 free: T', amount: -4.5 }]);
    expect(r.total).toBe(9);
  });
  test('incomplete groups give nothing extra', () => {
    expect(checkout(cart(['T', 1, 5]), [promo as never]).discounts.map((d) => d.amount)).toEqual([-1]);
    expect(checkout(cart(['T', 1, 6]), [promo as never]).discounts.map((d) => d.amount)).toEqual([-2]);
  });
  test('units across several lines of the same sku count together', () => {
    expect(checkout(cart(['T', 2, 2], ['X', 9, 1], ['T', 2, 1]), [promo as never]).total).toBe(13);
  });
  test('no line when nothing is free', () => {
    expect(checkout(cart(['T', 1, 2]), [promo as never]).discounts).toEqual([]);
    expect(checkout(cart(['X', 1, 9]), [promo as never]).discounts).toEqual([]);
  });
  test('bigger groups', () => {
    const p = { kind: 'buy-x-get-y', sku: 'T', buy: 3, free: 2 } as never;
    expect(checkout(cart(['T', 0.35, 10]), [p]).discounts.map((d) => d.amount)).toEqual([-1.4]);
  });
  test('promotions do not compound and keep their order', () => {
    const r = checkout(cart(['T', 10, 3]), [
      { kind: 'percent-off-sku', sku: 'T', percent: 10 },
      promo as never,
    ]);
    expect(r.discounts.map((d) => d.label)).toEqual(['10% off T', 'Buy 2 get 1 free: T']);
    expect(r.total).toBe(17);
  });
  test('total never goes below zero', () => {
    const r = checkout(cart(['T', 1, 3]), [{ kind: 'fixed-off-cart', amount: 5, minimum: 0 }, promo as never]);
    expect(r.total).toBe(0);
  });
});
