// Credit notes: crediting some or all of an invoice's quantities, so that an invoice plus
// its credit notes always equals the invoice recomputed for what remains.
import { type Figures, figuresFor, type Invoice, type TaxGroup } from './invoice.ts';
import { priceLine } from './lines.ts';
import { type Cents, parseScaled } from './money.ts';
import { err, ok, type Result } from './result.ts';
import type { TaxTable } from './tax.ts';

export type CreditRequestLine = Readonly<{ line: number; quantity: string }>;
export type CreditRequest = Readonly<{ number: string; lines: readonly CreditRequestLine[] }>;

// LINE is the 1-based invoice line, QUANTITY the thousandths credited by this note.
export type CreditNoteLine = Readonly<{ line: number; sku: string; quantity: number; net: Cents }>;

export type CreditNote = Readonly<{
  number: string;
  invoiceNumber: string;
  lines: readonly CreditNoteLine[];
  taxes: readonly TaxGroup[];
  linesNet: Cents;
  settlement: Cents;
  net: Cents;
  tax: Cents;
  gross: Cents;
  rounding: Cents;
  payable: Cents;
}>;

export type CreditError =
  | { kind: 'wrong-invoice'; number: string }
  | { kind: 'empty' }
  | { kind: 'unknown-line'; line: number }
  | { kind: 'duplicate-line'; line: number }
  | { kind: 'bad-quantity'; line: number }
  | { kind: 'not-creditable'; line: number }
  | { kind: 'over-credit'; line: number }
  | { kind: 'unknown-tax-code'; code: string };

const zeroless = (n: number): number => (n === 0 ? 0 : n);

// creditNote: the credit note REQUEST.number for INVOICE, after the EARLIER notes for it.
export const creditNote = (
  invoice: Invoice,
  table: TaxTable,
  request: CreditRequest,
  earlier: readonly CreditNote[],
): Result<CreditNote, CreditError> => {
  const foreign = earlier.find((n) => n.invoiceNumber !== invoice.number);
  if (foreign !== undefined) return err({ kind: 'wrong-invoice', number: foreign.number });
  if (request.lines.length === 0) return err({ kind: 'empty' });

  const before = invoice.lines.map((l) => l.quantity);
  for (const note of earlier) {
    for (const l of note.lines) before[l.line - 1] = (before[l.line - 1] ?? 0) - l.quantity;
  }
  const after = [...before];
  const credited = new Map<number, number>();
  for (const { line, quantity: text } of request.lines) {
    const original = Number.isInteger(line) ? invoice.lines[line - 1] : undefined;
    if (original === undefined || line < 1) return err({ kind: 'unknown-line', line });
    if (credited.has(line)) return err({ kind: 'duplicate-line', line });
    const quantity = parseScaled(text, 3);
    if (quantity === null || quantity <= 0) return err({ kind: 'bad-quantity', line });
    if (original.quantity <= 0) return err({ kind: 'not-creditable', line });
    const remaining = after[line - 1] ?? 0;
    if (quantity > remaining) return err({ kind: 'over-credit', line });
    after[line - 1] = remaining - quantity;
    credited.set(line, quantity);
  }

  const figuresAt = (quantities: readonly number[]): Result<Figures, CreditError> => {
    const lines = invoice.lines.map((l, i) => priceLine({ ...l, quantity: quantities[i] ?? 0 }));
    return figuresFor(lines, invoice.customer, invoice.settlementPercent, table);
  };
  const was = figuresAt(before);
  if (!was.ok) return was;
  const now = figuresAt(after);
  if (!now.ok) return now;

  const lines: CreditNoteLine[] = [];
  invoice.lines.forEach((l, i) => {
    const quantity = credited.get(i + 1);
    if (quantity === undefined) return;
    const net = priceLine({ ...l, quantity: after[i] ?? 0 }).net - priceLine({ ...l, quantity: before[i] ?? 0 }).net;
    lines.push({ line: i + 1, sku: l.sku, quantity, net: zeroless(net) });
  });
  const taxes: TaxGroup[] = [];
  was.value.taxes.forEach((w, i) => {
    const n = now.value.taxes[i] ?? w;
    const group = {
      code: w.code,
      net: zeroless(n.net - w.net),
      settlement: zeroless(n.settlement - w.settlement),
      base: zeroless(n.base - w.base),
      tax: zeroless(n.tax - w.tax),
    };
    if (group.net !== 0 || group.settlement !== 0 || group.base !== 0 || group.tax !== 0) taxes.push(group);
  });
  const diff = (key: 'linesNet' | 'settlement' | 'net' | 'tax' | 'gross' | 'rounding' | 'payable'): Cents =>
    zeroless(now.value[key] - was.value[key]);
  return ok({
    number: request.number,
    invoiceNumber: invoice.number,
    lines,
    taxes,
    linesNet: diff('linesNet'),
    settlement: diff('settlement'),
    net: diff('net'),
    tax: diff('tax'),
    gross: diff('gross'),
    rounding: diff('rounding'),
    payable: diff('payable'),
  });
};
