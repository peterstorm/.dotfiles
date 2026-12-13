// The chart of accounts: what each account is, which currency it is kept in, and how the
// accounts roll up into one another for the reports.
import { BASE_CURRENCY, type Currency, isCurrency } from './money.ts';
import { err, ok, type Result } from './result.ts';

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export type Side = 'debit' | 'credit';

export type Account = Readonly<{
  code: string;
  name: string;
  type: AccountType;
  currency: Currency;
  // The code of the account this one rolls up into, or null for a top-level account. The
  // hierarchy is the tree of these links; a code is only an identifier.
  parent: string | null;
  // Whether a foreign-currency balance is revalued at month end (see revalue.ts).
  monetary: boolean;
}>;

// A parsed chart: accounts keyed by code, iterating in ascending code order.
export type Chart = Readonly<{ accounts: ReadonlyMap<string, Account> }>;

// One row of a chart as it arrives from the spreadsheet export.
export type AccountRow = Readonly<{
  code: string;
  name: string;
  type: string;
  currency?: string;
  parent?: string;
  monetary?: boolean;
}>;

export type ChartError =
  | { kind: 'bad-code'; code: string }
  | { kind: 'duplicate-code'; code: string }
  | { kind: 'bad-type'; code: string; type: string }
  | { kind: 'bad-currency'; code: string; currency: string }
  | { kind: 'foreign-not-allowed'; code: string }
  | { kind: 'bad-parent'; code: string; parent: string; reason: string };

const TYPES: readonly AccountType[] = ['asset', 'liability', 'equity', 'income', 'expense'];
const isType = (text: string): text is AccountType => (TYPES as readonly string[]).includes(text);

// parseChart: ROWS to a chart, or the first rule a row breaks:
// - a code is four digits and unique;
// - the type is one of the five account types;
// - the currency defaults to the base currency; only asset and liability accounts may be
//   kept in a foreign currency;
// - a parent, when given, is another account of the same type, and following parents
//   never comes back to the account;
// - monetary defaults to true.
export const parseChart = (rows: readonly AccountRow[]): Result<Chart, ChartError> => {
  const parsed = new Map<string, Account>();
  for (const row of rows) {
    if (!/^\d{4}$/.test(row.code)) return err({ kind: 'bad-code', code: row.code });
    if (parsed.has(row.code)) return err({ kind: 'duplicate-code', code: row.code });
    if (!isType(row.type)) return err({ kind: 'bad-type', code: row.code, type: row.type });
    const currency = row.currency ?? BASE_CURRENCY;
    if (!isCurrency(currency)) return err({ kind: 'bad-currency', code: row.code, currency });
    if (currency !== BASE_CURRENCY && row.type !== 'asset' && row.type !== 'liability') {
      return err({ kind: 'foreign-not-allowed', code: row.code });
    }
    parsed.set(row.code, {
      code: row.code,
      name: row.name,
      type: row.type,
      currency,
      parent: row.parent ?? null,
      monetary: row.monetary ?? true,
    });
  }
  for (const account of parsed.values()) {
    if (account.parent === null) continue;
    const parent = parsed.get(account.parent);
    if (parent === undefined) return err({ kind: 'bad-parent', code: account.code, parent: account.parent, reason: 'no such account' });
    if (parent.type !== account.type) return err({ kind: 'bad-parent', code: account.code, parent: account.parent, reason: 'different type' });
    const seen = new Set([account.code]);
    for (let at: Account | undefined = parent; at !== undefined; at = at.parent === null ? undefined : parsed.get(at.parent)) {
      if (seen.has(at.code)) return err({ kind: 'bad-parent', code: account.code, parent: account.parent, reason: 'cycle' });
      seen.add(at.code);
    }
  }
  const sorted = [...parsed.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return ok({ accounts: new Map(sorted.map((a) => [a.code, a])) });
};

// normalSide: the side on which an account of TYPE normally carries its balance.
export const normalSide = (type: AccountType): Side => (type === 'asset' || type === 'expense' ? 'debit' : 'credit');

// onNormalSide: a debit-minus-credit figure restated on TYPE's normal side, so that an
// account carrying its usual balance shows a positive number (a payable of 100 is 100).
export const onNormalSide = (type: AccountType, debitMinusCredit: number): number => {
  const value = normalSide(type) === 'debit' ? debitMinusCredit : -debitMinusCredit;
  return value === 0 ? 0 : value;
};

export const accountOf = (chart: Chart, code: string): Account | undefined => chart.accounts.get(code);

// roots: the top-level accounts of TYPE, in code order.
export const roots = (chart: Chart, type: AccountType): Account[] =>
  [...chart.accounts.values()].filter((a) => a.type === type && a.parent === null);

// childrenOf: the accounts whose parent is CODE, in code order.
export const childrenOf = (chart: Chart, code: string): Account[] =>
  [...chart.accounts.values()].filter((a) => a.parent === code);

// descendants: every account below CODE in the hierarchy, at any depth, in code order.
export const descendants = (chart: Chart, code: string): Account[] => {
  const below = new Set<string>();
  const pending = [code];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    for (const child of childrenOf(chart, at)) {
      if (below.has(child.code)) continue;
      below.add(child.code);
      pending.push(child.code);
    }
  }
  return [...chart.accounts.values()].filter((a) => below.has(a.code));
};
