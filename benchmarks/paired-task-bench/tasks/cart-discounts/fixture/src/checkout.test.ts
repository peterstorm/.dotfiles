import { expect, test } from 'bun:test';
import { checkout, renderReceipt } from './checkout.ts';

test('no promotions', () => {
  const r = checkout({ lines: [{ sku: 'A', unitPrice: 2, quantity: 3 }] }, []);
  expect(r.total).toBe(6);
  expect(r.discounts).toEqual([]);
});

test('fixed off cart above the minimum', () => {
  const r = checkout({ lines: [{ sku: 'A', unitPrice: 30, quantity: 2 }] }, [{ kind: 'fixed-off-cart', amount: 5, minimum: 50 }]);
  expect(r.total).toBe(55);
});

test('the receipt lists every discount', () => {
  const r = checkout({ lines: [{ sku: 'A', unitPrice: 10, quantity: 1 }] }, [{ kind: 'percent-off-sku', sku: 'A', percent: 50 }]);
  expect(renderReceipt(r)).toContain('50% off A');
});
