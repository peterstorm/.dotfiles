// The journal: posting entries, reversing them, and locking closed periods.
import { accountOf, type Side } from './accounts.ts';
import { isIsoDate, type IsoDate } from './dates.ts';
import { type FxError, rateOn } from './fx.ts';
import { appendEntry, type Entry, entryById, isLocked, type Ledger, type PostedLine } from './ledger.ts';
import { BASE_CURRENCY, type Minor, type MoneyError, parseAmount, toBase } from './money.ts';
import { err, ok, type Result } from './result.ts';

// A line as entered. Exactly one of DEBIT and CREDIT, a positive decimal in the account's
// currency. BASE optionally fixes the base-currency value of a foreign-currency line (the
// rate the bank actually applied); without it the line is converted at the entry date's rate.
export type LineInput = Readonly<{ account: string; debit?: string; credit?: string; base?: string }>;

export type EntryInput = Readonly<{ id: string; date: string; memo: string; lines: readonly LineInput[] }>;

export type JournalError =
  | { kind: 'duplicate-id'; id: string }
  | { kind: 'bad-date'; date: string }
  | { kind: 'locked'; date: IsoDate; lockedThrough: IsoDate }
  | { kind: 'too-few-lines'; id: string }
  | { kind: 'unknown-account'; account: string }
  | { kind: 'bad-line'; account: string; reason: string }
  | { kind: 'money'; error: MoneyError }
  | { kind: 'fx'; error: FxError }
  | { kind: 'unbalanced'; id: string; debit: Minor; credit: Minor }
  | { kind: 'not-found'; id: string }
  | { kind: 'reversal-of-reversal'; id: string }
  | { kind: 'already-reversed'; id: string; by: string }
  | { kind: 'reversal-before-original'; id: string; date: IsoDate };

// checkHeader: the rules every new entry meets, whatever made it.
export const checkHeader = (ledger: Ledger, id: string, date: string): Result<IsoDate, JournalError> => {
  if (id === '' || entryById(ledger, id) !== undefined) return err({ kind: 'duplicate-id', id });
  if (!isIsoDate(date)) return err({ kind: 'bad-date', date });
  if (isLocked(ledger, date)) return err({ kind: 'locked', date, lockedThrough: ledger.lockedThrough ?? date });
  return ok(date);
};

const postLine = (ledger: Ledger, date: IsoDate, line: LineInput): Result<PostedLine, JournalError> => {
  const account = accountOf(ledger.chart, line.account);
  if (account === undefined) return err({ kind: 'unknown-account', account: line.account });
  if ((line.debit === undefined) === (line.credit === undefined)) {
    return err({ kind: 'bad-line', account: line.account, reason: 'exactly one of debit or credit' });
  }
  const side: Side = line.debit !== undefined ? 'debit' : 'credit';
  const amount = parseAmount(line.debit ?? line.credit ?? '', account.currency);
  if (!amount.ok) return err({ kind: 'money', error: amount.error });
  if (amount.value <= 0) return err({ kind: 'bad-line', account: line.account, reason: 'amount must be positive' });

  if (account.currency === BASE_CURRENCY) {
    if (line.base !== undefined) {
      const base = parseAmount(line.base, BASE_CURRENCY);
      if (!base.ok) return err({ kind: 'money', error: base.error });
      if (base.value !== amount.value) {
        return err({ kind: 'bad-line', account: line.account, reason: 'base differs from amount on a base-currency account' });
      }
    }
    return ok({ account: account.code, side, amount: amount.value, base: amount.value });
  }
  if (line.base !== undefined) {
    const base = parseAmount(line.base, BASE_CURRENCY);
    if (!base.ok) return err({ kind: 'money', error: base.error });
    if (base.value <= 0) return err({ kind: 'bad-line', account: line.account, reason: 'base must be positive' });
    return ok({ account: account.code, side, amount: amount.value, base: base.value });
  }
  const rate = rateOn(ledger.rates, account.currency, date);
  if (!rate.ok) return err({ kind: 'fx', error: rate.error });
  return ok({ account: account.code, side, amount: amount.value, base: toBase(amount.value, account.currency, rate.value) });
};

// checkBalanced: the entry's base debits equal its base credits.
export const checkBalanced = (id: string, lines: readonly PostedLine[]): Result<void, JournalError> => {
  const debit = lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.base, 0);
  const credit = lines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.base, 0);
  return debit === credit ? ok(undefined) : err({ kind: 'unbalanced', id, debit, credit });
};

// post: LEDGER with INPUT posted as a manual entry, or the first rule it breaks, checked
// in this order: the id is new and non-empty; the date is a calendar day outside the
// locked period; there are at least two lines; each line in turn (known account, exactly
// one side, a positive amount in the account's currency, a base that equals the amount
// on a base-currency account, a rate when one is needed); the entry balances in base.
export const post = (ledger: Ledger, input: EntryInput): Result<Ledger, JournalError> => {
  const date = checkHeader(ledger, input.id, input.date);
  if (!date.ok) return date;
  if (input.lines.length < 2) return err({ kind: 'too-few-lines', id: input.id });
  const lines: PostedLine[] = [];
  for (const line of input.lines) {
    const posted = postLine(ledger, date.value, line);
    if (!posted.ok) return posted;
    lines.push(posted.value);
  }
  const balanced = checkBalanced(input.id, lines);
  if (!balanced.ok) return balanced;
  return ok(appendEntry(ledger, { id: input.id, date: date.value, memo: input.memo, kind: 'manual', reverses: null, lines }));
};

const flip = (side: Side): Side => (side === 'debit' ? 'credit' : 'debit');

export type ReversalInput = Readonly<{ id: string; date: string; reverses: string }>;

// reverse: LEDGER with a reversal of entry INPUT.reverses posted as INPUT.id on INPUT.date.
// A reversal mirrors the original exactly: every line, in the same order, on the other
// side, with the same amount and the same base (it is not converted again, whatever the
// rate on the reversal date). Its memo is "Reversal of <id>: <memo>". An entry is reversed
// at most once, a reversal is never reversed, and a reversal is not dated before the
// original. Any entry kind other than a reversal can be reversed, revaluations included.
export const reverse = (ledger: Ledger, input: ReversalInput): Result<Ledger, JournalError> => {
  const original = entryById(ledger, input.reverses);
  if (original === undefined) return err({ kind: 'not-found', id: input.reverses });
  if (original.kind === 'reversal') return err({ kind: 'reversal-of-reversal', id: original.id });
  const earlier = ledger.entries.find((e) => e.reverses === original.id);
  if (earlier !== undefined) return err({ kind: 'already-reversed', id: original.id, by: earlier.id });
  const date = checkHeader(ledger, input.id, input.date);
  if (!date.ok) return date;
  if (date.value < original.date) return err({ kind: 'reversal-before-original', id: original.id, date: date.value });
  const entry: Entry = {
    id: input.id,
    date: date.value,
    memo: `Reversal of ${original.id}: ${original.memo}`,
    kind: 'reversal',
    reverses: original.id,
    lines: original.lines.map((l) => ({ ...l, side: flip(l.side) })),
  };
  return ok(appendEntry(ledger, entry));
};

// lock: LEDGER with every date on or before THROUGH closed to posting. A lock never moves
// back: locking through an earlier date than the current lock changes nothing.
export const lock = (ledger: Ledger, through: string): Result<Ledger, JournalError> => {
  if (!isIsoDate(through)) return err({ kind: 'bad-date', date: through });
  if (ledger.lockedThrough !== null && through <= ledger.lockedThrough) return ok(ledger);
  return ok({ ...ledger, lockedThrough: through });
};
