import { type Money, times } from './money.ts';

export type Line = { sku: string; unitPrice: Money; quantity: number };
export type Cart = { lines: Line[] };

export const lineTotal = (line: Line): Money => times(line.unitPrice, line.quantity);
