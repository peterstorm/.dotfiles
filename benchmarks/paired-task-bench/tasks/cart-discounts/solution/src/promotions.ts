import { type Cart, lineTotal } from './cart.ts';
import { add, type Money, percentOf, times } from './money.ts';

export type Promotion =
  | { kind: 'percent-off-sku'; sku: string; percent: number }
  | { kind: 'fixed-off-cart'; amount: Money; minimum: Money }
  | { kind: 'buy-x-get-y'; sku: string; buy: number; free: number };

export type DiscountLine = { label: string; amount: Money };

// discountFor: the discount line a promotion gives on CART (amount negative), or null.
export const discountFor = (cart: Cart, promotion: Promotion): DiscountLine | null => {
  switch (promotion.kind) {
    case 'percent-off-sku': {
      let off = 0;
      for (const line of cart.lines) {
        if (line.sku === promotion.sku) off = add(off, percentOf(lineTotal(line), promotion.percent));
      }
      return off === 0 ? null : { label: `${promotion.percent}% off ${promotion.sku}`, amount: -off };
    }
    case 'fixed-off-cart': {
      const subtotal = cart.lines.reduce((sum, line) => add(sum, lineTotal(line)), 0);
      return subtotal >= promotion.minimum ? { label: `${promotion.amount} off orders over ${promotion.minimum}`, amount: -promotion.amount } : null;
    }
    case 'buy-x-get-y': {
      const { sku, buy, free } = promotion;
      const lines = cart.lines.filter((l) => l.sku === sku);
      const units = lines.reduce((n, l) => n + l.quantity, 0);
      const freeUnits = Math.floor(units / (buy + free)) * free;
      const unitPrice = lines[0]?.unitPrice ?? 0;
      const off = times(unitPrice, freeUnits);
      return off === 0 ? null : { label: `Buy ${buy} get ${free} free: ${sku}`, amount: -off };
    }
  }
};
