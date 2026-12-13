// Tax codes and the tax on one tax group.
import { type Cents, formatScaled, parseScaled, roundHalfEven } from './money.ts';
import { err, ok, type Result } from './result.ts';

// How a customer is taxed. An exempt or reverse-charge customer is charged no tax at all;
// the invoice still lists its tax groups, each with tax 0.
export type TaxMode = 'standard' | 'exempt' | 'reverse-charge';

// A tax code as configured: a rate in percent, a decimal from 0 to 100 with at most three
// decimals ("21", "6.5").
export type TaxRow = Readonly<{ code: string; rate: string }>;

// A parsed tax code; RATE is in millipercent (21% is 21000).
export type TaxCode = Readonly<{ code: string; rate: number }>;

export type TaxTable = ReadonlyMap<string, TaxCode>;

export type TaxError = { kind: 'bad-tax-code'; code: string; reason: string };

const parseRatePercent = (text: string): number | null => {
  const rate = parseScaled(text, 3);
  return rate === null || rate < 0 || rate > 100_000 ? null : rate;
};

// parseTaxTable: ROWS to a table keyed by code, or the first bad row: an empty or repeated
// code, or a rate that is not a decimal from 0 to 100 with at most three decimals.
export const parseTaxTable = (rows: readonly TaxRow[]): Result<TaxTable, TaxError> => {
  const table = new Map<string, TaxCode>();
  for (const row of rows) {
    if (row.code === '') return err({ kind: 'bad-tax-code', code: row.code, reason: 'empty code' });
    if (table.has(row.code)) return err({ kind: 'bad-tax-code', code: row.code, reason: 'duplicate code' });
    const rate = parseRatePercent(row.rate);
    if (rate === null) return err({ kind: 'bad-tax-code', code: row.code, reason: 'bad rate' });
    table.set(row.code, { code: row.code, rate });
  }
  return ok(table);
};

// taxOn: the tax on a group whose taxable BASE is in cents: BASE times the rate, rounded
// half to even once for the whole group. QUIRK(INV-12): once per group, never per line;
// the tax authority's sample invoices are computed this way.
export const taxOn = (code: TaxCode, base: Cents): Cents => {
  const tax = Number(roundHalfEven(BigInt(base) * BigInt(code.rate), 100_000n));
  return tax === 0 ? 0 : tax;
};

// rateLabel: how the invoice text names a code's rate: "21%", "6,5%".
export const rateLabel = (code: TaxCode): string => `${formatScaled(code.rate, 3)}%`;
