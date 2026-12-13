// Invoice lines: parsing what sales enters, merging repeated lines, and pricing each line.
import { type Cents, parseScaled, roundHalfUp, truncate } from './money.ts';
import { err, ok, type Result } from './result.ts';
import type { TaxTable } from './tax.ts';

// A line as entered. QUANTITY is a decimal with at most three decimals and may be negative
// (goods taken back on the same invoice). UNIT_PRICE has at most four decimals and may be
// negative (a rebate). DISCOUNT_PERCENT, default "0", is from 0 to 100 with at most two
// decimals. TAX_CODE defaults to the invoice's default tax code.
export type LineInput = Readonly<{
  sku: string;
  description: string;
  quantity: string;
  unitPrice: string;
  discountPercent?: string;
  taxCode?: string;
}>;

// A parsed line: QUANTITY in thousandths, UNIT_PRICE in price units (1/10,000),
// DISCOUNT_PERCENT in basis points.
export type ParsedLine = Readonly<{
  sku: string;
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  taxCode: string;
}>;

// A priced line: GROSS is quantity times unit price, DISCOUNT the line discount, NET the
// difference, all in cents.
export type PricedLine = ParsedLine & Readonly<{ gross: Cents; discount: Cents; net: Cents }>;

export type LineField = 'sku' | 'quantity' | 'unitPrice' | 'discountPercent' | 'taxCode';

// INDEX is the position of the offending line in the input, from 0.
export type LineError = { kind: 'bad-line'; index: number; field: LineField };

// parseLines: INPUTS parsed in order, or the first bad field of the first bad line (fields
// checked in the order sku, quantity, unitPrice, discountPercent, taxCode). The sku must
// be non-empty; the tax code must be in TABLE.
export const parseLines = (
  inputs: readonly LineInput[],
  table: TaxTable,
  defaultTaxCode: string,
): Result<ParsedLine[], LineError> => {
  const parsed: ParsedLine[] = [];
  for (const [index, input] of inputs.entries()) {
    const bad = (field: LineField) => err({ kind: 'bad-line' as const, index, field });
    if (input.sku.trim() === '') return bad('sku');
    const quantity = parseScaled(input.quantity, 3);
    if (quantity === null) return bad('quantity');
    const unitPrice = parseScaled(input.unitPrice, 4);
    if (unitPrice === null) return bad('unitPrice');
    const discountPercent = parseScaled(input.discountPercent ?? '0', 2);
    if (discountPercent === null || discountPercent < 0 || discountPercent > 10_000) return bad('discountPercent');
    const taxCode = input.taxCode ?? defaultTaxCode;
    if (!table.has(taxCode)) return bad('taxCode');
    parsed.push({ sku: input.sku.trim(), description: input.description, quantity, unitPrice, discountPercent, taxCode });
  }
  return ok(parsed);
};

// mergeLines: lines with the same sku, unit price, discount and tax code become one line
// at the position of the first, with the quantities added and the first one's description.
// QUIRK(INV-3): merging happens on quantities, before any rounding, so three lines of
// 0.333 at 1.00 are one line of 0.999 at 1.00. Then any line whose merged quantity is 0
// is dropped (QUIRK(INV-4): a sale and its return on the same invoice leave no line).
export const mergeLines = (lines: readonly ParsedLine[]): ParsedLine[] => {
  const merged: ParsedLine[] = [];
  const at = new Map<string, number>();
  for (const line of lines) {
    const key = JSON.stringify([line.sku, line.unitPrice, line.discountPercent, line.taxCode]);
    const index = at.get(key);
    const existing = index === undefined ? undefined : merged[index];
    if (index === undefined || existing === undefined) {
      at.set(key, merged.length);
      merged.push(line);
    } else {
      merged[index] = { ...existing, quantity: existing.quantity + line.quantity };
    }
  }
  return merged.filter((l) => l.quantity !== 0);
};

// priceLine: GROSS is quantity times unit price rounded half up to the cent (see
// roundHalfUp: an exact half goes toward +infinity, so a gross of -2.5 cents is -2).
// DISCOUNT is GROSS times the discount percentage, truncated toward zero to the cent.
// QUIRK(INV-9): truncated, not rounded; the old till did it and contracts quote it.
export const priceLine = (line: ParsedLine): PricedLine => {
  const gross = Number(roundHalfUp(BigInt(line.quantity) * BigInt(line.unitPrice), 100_000n));
  const discount = Number(truncate(BigInt(gross) * BigInt(line.discountPercent), 10_000n));
  return { ...line, gross: gross === 0 ? 0 : gross, discount: discount === 0 ? 0 : discount, net: gross - discount };
};
