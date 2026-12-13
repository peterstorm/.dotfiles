// Tax codes and the tax on one tax group.
import { type Cents, formatScaled, parseScaled, roundHalfEven } from './money.ts';
import { err, ok, type Result } from './result.ts';

// How a customer is taxed. An exempt or reverse-charge customer is charged no tax at all;
// the invoice still lists its tax groups, each with tax 0.
export type TaxMode = 'standard' | 'exempt' | 'reverse-charge';

// One tier of a tiered code as configured: UP_TO is where the tier ends (a positive amount
// with at most two decimals), absent on the last, open-ended tier.
export type TierRow = Readonly<{ upTo?: string; rate: string }>;

// A tax code as configured: exactly one of RATE, a percentage from 0 to 100 with at most
// three decimals ("21", "6.5"), and TIERS.
export type TaxRow = Readonly<{ code: string; rate?: string; tiers?: readonly TierRow[] }>;

// A parsed tier: UP_TO in cents (null on the last tier), RATE in millipercent.
export type Tier = Readonly<{ upTo: Cents | null; rate: number }>;

// A parsed tax code. A flat RATE is in millipercent (21% is 21000).
export type TaxCode =
  | Readonly<{ kind: 'flat'; code: string; rate: number }>
  | Readonly<{ kind: 'tiered'; code: string; tiers: readonly Tier[] }>;

export type TaxTable = ReadonlyMap<string, TaxCode>;

export type TaxError = { kind: 'bad-tax-code'; code: string; reason: string };

const parseRatePercent = (text: string): number | null => {
  const rate = parseScaled(text, 3);
  return rate === null || rate < 0 || rate > 100_000 ? null : rate;
};

const parseTiers = (rows: readonly TierRow[]): Tier[] | string => {
  if (rows.length === 0) return 'no tiers';
  const tiers: Tier[] = [];
  for (const [i, row] of rows.entries()) {
    const rate = parseRatePercent(row.rate);
    if (rate === null) return 'bad rate';
    if (i === rows.length - 1) {
      if (row.upTo !== undefined) return 'the last tier is open-ended';
      tiers.push({ upTo: null, rate });
      continue;
    }
    const upTo = row.upTo === undefined ? null : parseScaled(row.upTo, 2);
    if (upTo === null || upTo <= 0) return 'bad tier bound';
    if (upTo <= (tiers.at(-1)?.upTo ?? 0)) return 'tier bounds must increase';
    tiers.push({ upTo, rate });
  }
  return tiers;
};

const parseCode = (row: TaxRow): TaxCode | string => {
  if ((row.rate === undefined) === (row.tiers === undefined)) return 'exactly one of rate or tiers';
  if (row.tiers !== undefined) {
    const tiers = parseTiers(row.tiers);
    return typeof tiers === 'string' ? tiers : { kind: 'tiered', code: row.code, tiers };
  }
  const rate = parseRatePercent(row.rate ?? '');
  return rate === null ? 'bad rate' : { kind: 'flat', code: row.code, rate };
};

// parseTaxTable: ROWS to a table keyed by code, or the first bad row: an empty or repeated
// code, a rate that is not a decimal from 0 to 100 with at most three decimals, or bad
// tiers (see TaxRow and TierRow).
export const parseTaxTable = (rows: readonly TaxRow[]): Result<TaxTable, TaxError> => {
  const table = new Map<string, TaxCode>();
  for (const row of rows) {
    if (row.code === '') return err({ kind: 'bad-tax-code', code: row.code, reason: 'empty code' });
    if (table.has(row.code)) return err({ kind: 'bad-tax-code', code: row.code, reason: 'duplicate code' });
    const code = parseCode(row);
    if (typeof code === 'string') return err({ kind: 'bad-tax-code', code: row.code, reason: code });
    table.set(row.code, code);
  }
  return ok(table);
};

// exactTax: the unrounded tax on a non-negative BASE, in cents times 100,000.
const exactTax = (code: TaxCode, base: bigint): bigint => {
  if (code.kind === 'flat') return base * BigInt(code.rate);
  let sum = 0n;
  let floor = 0n;
  for (const tier of code.tiers) {
    const ceiling = tier.upTo === null || BigInt(tier.upTo) > base ? base : BigInt(tier.upTo);
    if (ceiling > floor) sum += (ceiling - floor) * BigInt(tier.rate);
    if (ceiling === base) break;
    floor = ceiling;
  }
  return sum;
};

// taxOn: the tax on a group whose taxable BASE is in cents, rounded half to even once for
// the whole group. QUIRK(INV-12): once per group, never per line; the tax authority's
// sample invoices are computed this way. A flat code taxes BASE at its rate. A tiered code
// taxes each slice of BASE at its tier's rate (up to the first bound at the first rate,
// from there to the second bound at the second, and so on) and rounds the exact sum. A
// negative BASE is taxed as minus the tax on its absolute value.
export const taxOn = (code: TaxCode, base: Cents): Cents => {
  const exact = exactTax(code, BigInt(Math.abs(base)));
  const tax = Number(roundHalfEven(base < 0 ? -exact : exact, 100_000n));
  return tax === 0 ? 0 : tax;
};

// rateLabel: how the invoice text names a code's rate: "21%", "6,5%", or "tiered".
export const rateLabel = (code: TaxCode): string => (code.kind === 'flat' ? `${formatScaled(code.rate, 3)}%` : 'tiered');
