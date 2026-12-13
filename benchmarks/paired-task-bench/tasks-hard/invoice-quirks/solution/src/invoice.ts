// Building an invoice: lines, the minimum charge, the settlement discount, tax per group,
// totals and cash rounding.
import { type LineError, type LineInput, mergeLines, parseLines, type PricedLine, priceLine } from './lines.ts';
import { type Cents, parseScaled, roundHalfEven, roundHalfUp } from './money.ts';
import { err, ok, type Result } from './result.ts';
import { type TaxMode, type TaxTable, taxOn } from './tax.ts';

export type Customer = Readonly<{
  id: string;
  name: string;
  taxMode: TaxMode;
  // A floor on the lines total, a decimal amount with at most two decimals (see buildInvoice).
  minimumCharge?: string;
  // Whether the payable amount is rounded to 5 cents (cash customers).
  cashRounding?: boolean;
  // The early-payment discount, a percentage from 0 to 100 with at most two decimals.
  settlementPercent?: string;
}>;

export type InvoiceInput = Readonly<{
  series: string;
  year: number;
  sequence: number;
  customer: Customer;
  lines: readonly LineInput[];
}>;

// One tax group: the lines sharing a tax code. NET is the sum of their nets, SETTLEMENT the
// group's share of the settlement discount, BASE = NET - SETTLEMENT is taxed, TAX is the tax.
export type TaxGroup = Readonly<{ code: string; net: Cents; settlement: Cents; base: Cents; tax: Cents }>;

export type Invoice = Readonly<{
  number: string;
  customer: Customer;
  // In basis points.
  settlementPercent: number;
  lines: readonly PricedLine[];
  taxes: readonly TaxGroup[];
  // The sum of the line nets.
  linesNet: Cents;
  // The sum of the groups' settlement discounts.
  settlement: Cents;
  // LINES_NET - SETTLEMENT.
  net: Cents;
  // The sum of the groups' tax.
  tax: Cents;
  // NET + TAX.
  gross: Cents;
  // What cash rounding added (0 without cash rounding).
  rounding: Cents;
  // GROSS + ROUNDING: what the customer pays.
  payable: Cents;
}>;

export type InvoiceError =
  | { kind: 'bad-number' }
  | { kind: 'bad-customer'; field: 'minimumCharge' | 'settlementPercent' }
  | { kind: 'unknown-tax-code'; code: string }
  | { kind: 'empty' }
  | LineError;

export type InvoiceOptions = Readonly<{ table: TaxTable; defaultTaxCode: string }>;

export const MINIMUM_CHARGE_SKU = 'MIN';
export const MINIMUM_CHARGE_DESCRIPTION = 'Minimum charge top-up';

// invoiceNumber: "<series>-<year>-<sequence in five digits>", e.g. "INV-2026-00042". The
// series is two to five capital letters, the year from 2000 to 2099, the sequence from 1 to
// 99999.
export const invoiceNumber = (series: string, year: number, sequence: number): string | null => {
  if (!/^[A-Z]{2,5}$/.test(series)) return null;
  if (!Number.isInteger(year) || year < 2000 || year > 2099) return null;
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 99_999) return null;
  return `${series}-${year}-${String(sequence).padStart(5, '0')}`;
};

// buildInvoice: INPUT priced, in these steps.
//  1. The number (bad-number), the customer's minimum charge (at least 0) and settlement
//     percentage (bad-customer), the default tax code (unknown-tax-code), then the lines
//     (parseLines).
//  2. Lines are merged and zero-quantity lines dropped (mergeLines); nothing left is empty.
//  3. Each line is priced (priceLine).
//  4. Minimum charge. QUIRK(INV-15): when the sum of the line nets is above zero but below
//     the customer's minimum charge, one more line makes up the difference: sku "MIN",
//     description "Minimum charge top-up", quantity 1, the difference as unit price, no
//     discount, the default tax code. It is added before the settlement discount, which
//     therefore applies to it too.
//  5. Tax groups, one per tax code, in the order the codes first appear in the lines. Each
//     group's settlement is NET times the settlement percentage rounded half to even
//     (QUIRK(INV-12): per group, not per invoice), its BASE is NET - SETTLEMENT, and its
//     TAX is taxOn(BASE), or 0 for an exempt or reverse-charge customer.
//  6. Totals as documented on Invoice. QUIRK(INV-21): cash rounding takes GROSS to a
//     multiple of 5 cents, an exact half (2.5 cents) going toward +infinity.
export const buildInvoice = (input: InvoiceInput, options: InvoiceOptions): Result<Invoice, InvoiceError> => {
  const number = invoiceNumber(input.series, input.year, input.sequence);
  if (number === null) return err({ kind: 'bad-number' });
  const { customer } = input;
  const minimum = parseScaled(customer.minimumCharge ?? '0', 2);
  if (minimum === null || minimum < 0) return err({ kind: 'bad-customer', field: 'minimumCharge' });
  const settlementPercent = parseScaled(customer.settlementPercent ?? '0', 2);
  if (settlementPercent === null || settlementPercent < 0 || settlementPercent > 10_000) {
    return err({ kind: 'bad-customer', field: 'settlementPercent' });
  }
  if (!options.table.has(options.defaultTaxCode)) return err({ kind: 'unknown-tax-code', code: options.defaultTaxCode });
  const parsed = parseLines(input.lines, options.table, options.defaultTaxCode);
  if (!parsed.ok) return parsed;

  const merged = mergeLines(parsed.value);
  if (merged.length === 0) return err({ kind: 'empty' });
  const lines = merged.map(priceLine);

  const beforeMinimum = lines.reduce((sum, l) => sum + l.net, 0);
  if (beforeMinimum > 0 && beforeMinimum < minimum) {
    lines.push(
      priceLine({
        sku: MINIMUM_CHARGE_SKU,
        description: MINIMUM_CHARGE_DESCRIPTION,
        quantity: 1000,
        unitPrice: (minimum - beforeMinimum) * 100,
        discountPercent: 0,
        taxCode: options.defaultTaxCode,
      }),
    );
  }

  const figures = figuresFor(lines, customer, settlementPercent, options.table);
  if (!figures.ok) return figures;
  return ok({ number, customer, settlementPercent, lines, ...figures.value });
};

// The figures steps 5 and 6 compute from priced lines.
export type Figures = Pick<Invoice, 'taxes' | 'linesNet' | 'settlement' | 'net' | 'tax' | 'gross' | 'rounding' | 'payable'>;

// figuresFor: steps 5 and 6 of buildInvoice over LINES exactly as given: nothing is merged,
// dropped or topped up.
export const figuresFor = (
  lines: readonly PricedLine[],
  customer: Customer,
  settlementPercent: number,
  table: TaxTable,
): Result<Figures, { kind: 'unknown-tax-code'; code: string }> => {
  const taxes: TaxGroup[] = [];
  for (const code of new Set(lines.map((l) => l.taxCode))) {
    const taxCode = table.get(code);
    if (taxCode === undefined) return err({ kind: 'unknown-tax-code', code });
    const net = lines.filter((l) => l.taxCode === code).reduce((sum, l) => sum + l.net, 0);
    const settlement = Number(roundHalfEven(BigInt(net) * BigInt(settlementPercent), 10_000n));
    const base = net - settlement;
    const tax = customer.taxMode === 'standard' ? taxOn(taxCode, base) : 0;
    taxes.push({ code, net, settlement: settlement === 0 ? 0 : settlement, base, tax });
  }

  const linesNet = lines.reduce((sum, l) => sum + l.net, 0);
  const settlement = taxes.reduce((sum, t) => sum + t.settlement, 0);
  const net = linesNet - settlement;
  const tax = taxes.reduce((sum, t) => sum + t.tax, 0);
  const gross = net + tax;
  const rounding = customer.cashRounding === true ? Number(roundHalfUp(BigInt(gross), 5n)) * 5 - gross : 0;
  return ok({ taxes, linesNet, settlement, net, tax, gross, rounding, payable: gross + rounding });
};
