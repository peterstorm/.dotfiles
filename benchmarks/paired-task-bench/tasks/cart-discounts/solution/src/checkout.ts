import { type Cart, lineTotal } from './cart.ts';
import { add, formatMoney, type Money } from './money.ts';
import { type DiscountLine, discountFor, type Promotion } from './promotions.ts';

export type Receipt = { subtotal: Money; discounts: DiscountLine[]; total: Money };

export const checkout = (cart: Cart, promotions: Promotion[]): Receipt => {
  const subtotal = cart.lines.reduce((sum, line) => add(sum, lineTotal(line)), 0);
  const discounts = promotions.map((p) => discountFor(cart, p)).filter((d): d is DiscountLine => d !== null);
  const total = discounts.reduce((sum, d) => add(sum, d.amount), subtotal);
  return { subtotal, discounts, total: Math.max(0, total) };
};

export const renderReceipt = (receipt: Receipt): string =>
  [
    `Subtotal ${formatMoney(receipt.subtotal)}`,
    ...receipt.discounts.map((d) => `${d.label} ${formatMoney(d.amount)}`),
    `Total ${formatMoney(receipt.total)}`,
  ].join('\n');
