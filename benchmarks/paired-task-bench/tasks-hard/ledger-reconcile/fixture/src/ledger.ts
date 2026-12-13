// The ledger value and the queries the journal, the revaluation and the reports share.
// A ledger is immutable: posting returns a new one.
import { type Chart, type Side, accountOf, onNormalSide } from './accounts.ts';
import type { IsoDate } from './dates.ts';
import type { RateTable } from './fx.ts';
import type { Minor } from './money.ts';

// A posted line. AMOUNT is in the account's currency, BASE in the base currency; both are
// positive, except on a revaluation line, whose AMOUNT is 0.
export type PostedLine = Readonly<{ account: string; side: Side; amount: Minor; base: Minor }>;

export type EntryKind = 'manual' | 'reversal' | 'revaluation';

export type Entry = Readonly<{
  id: string;
  date: IsoDate;
  memo: string;
  kind: EntryKind;
  // For a reversal, the id of the entry it reverses; otherwise null.
  reverses: string | null;
  lines: readonly PostedLine[];
}>;

export type Ledger = Readonly<{
  chart: Chart;
  rates: RateTable;
  // In posting order, which need not be date order.
  entries: readonly Entry[];
  // Nothing may be posted on or before this date; null when no period is locked.
  lockedThrough: IsoDate | null;
}>;

export const openLedger = (chart: Chart, rates: RateTable): Ledger => ({ chart, rates, entries: [], lockedThrough: null });

export const entryById = (ledger: Ledger, id: string): Entry | undefined => ledger.entries.find((e) => e.id === id);

// Per account, what was posted to it: debits and credits in the account's currency and in
// the base currency.
export type Totals = Readonly<{ debit: Minor; credit: Minor; baseDebit: Minor; baseCredit: Minor }>;

export const ZERO_TOTALS: Totals = { debit: 0, credit: 0, baseDebit: 0, baseCredit: 0 };

// A date range, both ends inclusive; a missing end is open.
export type Period = Readonly<{ from?: IsoDate; to?: IsoDate }>;

const inPeriod = (date: IsoDate, period: Period): boolean =>
  (period.from === undefined || date >= period.from) && (period.to === undefined || date <= period.to);

// totalsByAccount: the totals of every account with a line in an entry dated in PERIOD.
// Accounts without such a line are absent.
export const totalsByAccount = (ledger: Ledger, period: Period): Map<string, Totals> => {
  const totals = new Map<string, Totals>();
  for (const entry of ledger.entries) {
    if (!inPeriod(entry.date, period)) continue;
    for (const line of entry.lines) {
      const t = totals.get(line.account) ?? ZERO_TOTALS;
      totals.set(
        line.account,
        line.side === 'debit'
          ? { ...t, debit: t.debit + line.amount, baseDebit: t.baseDebit + line.base }
          : { ...t, credit: t.credit + line.amount, baseCredit: t.baseCredit + line.base },
      );
    }
  }
  return totals;
};

// A balance in the account's currency (AMOUNT) and in the base currency (BASE).
export type Balance = Readonly<{ amount: Minor; base: Minor }>;

// debitBalance: TOTALS as debit-minus-credit figures (a credit balance is negative).
export const debitBalance = (totals: Totals): Balance => ({
  amount: totals.debit - totals.credit,
  base: totals.baseDebit - totals.baseCredit,
});

// balanceOf: the balance of account CODE over the entries dated on or before AS_OF, stated
// on the account's normal side (see onNormalSide): a payable owed 100 is { amount: 100, … }.
export const balanceOf = (ledger: Ledger, code: string, asOf: IsoDate): Balance => {
  const account = accountOf(ledger.chart, code);
  if (account === undefined) return { amount: 0, base: 0 };
  const raw = debitBalance(totalsByAccount(ledger, { to: asOf }).get(code) ?? ZERO_TOTALS);
  return { amount: onNormalSide(account.type, raw.amount), base: onNormalSide(account.type, raw.base) };
};

// isLocked: whether DATE falls in the locked period.
export const isLocked = (ledger: Ledger, date: IsoDate): boolean => ledger.lockedThrough !== null && date <= ledger.lockedThrough;

// appendEntry: LEDGER with ENTRY posted after the existing ones. The caller has checked it.
export const appendEntry = (ledger: Ledger, entry: Entry): Ledger => ({ ...ledger, entries: [...ledger.entries, entry] });
