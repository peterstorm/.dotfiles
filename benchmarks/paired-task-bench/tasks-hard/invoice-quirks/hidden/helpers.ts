// Shared by the hidden tests. Imports only modules the fixture already has.
import { expect as bunExpect } from 'bun:test';
import { buildInvoice, type Customer, type Invoice } from '../src/invoice.ts';
import type { LineInput } from '../src/lines.ts';
import { parseTaxTable, type TaxRow, type TaxTable } from '../src/tax.ts';

// Bun's equality tells -0 from 0; no prompt fixes the sign of a zero, so every value is
// compared with its zeros made positive.
const clean = (v: unknown): unknown => {
  if (typeof v === 'number') return v === 0 ? 0 : v;
  if (Array.isArray(v)) return v.map(clean);
  if (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
  }
  return v;
};
export const expect = (actual: unknown) => bunExpect(clean(actual));

export const tableOf = (rows: TaxRow[]): TaxTable => {
  const t = parseTaxTable(rows);
  if (!t.ok) throw new Error(JSON.stringify(t.error));
  return t.value;
};

export const plain: Customer = { id: 'C-1', name: 'Bakkerij Jansen', taxMode: 'standard' };

export const invoicing = (table: TaxTable) => {
  const build = (lines: LineInput[], customer: Customer = plain, defaultTaxCode = 'STD') =>
    buildInvoice({ series: 'INV', year: 2026, sequence: 42, customer, lines }, { table, defaultTaxCode });
  const invoice = (lines: LineInput[], customer: Customer = plain, defaultTaxCode = 'STD'): Invoice => {
    const r = build(lines, customer, defaultTaxCode);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    return r.value;
  };
  return { build, invoice };
};

export const line = (sku: string, quantity: string, unitPrice: string, extra: Partial<LineInput> = {}): LineInput => ({
  sku,
  description: sku.toLowerCase(),
  quantity,
  unitPrice,
  ...extra,
});

export const totals = (x: Pick<Invoice, 'linesNet' | 'settlement' | 'net' | 'tax' | 'gross' | 'rounding' | 'payable'>) => [
  x.linesNet,
  x.settlement,
  x.net,
  x.tax,
  x.gross,
  x.rounding,
  x.payable,
];
