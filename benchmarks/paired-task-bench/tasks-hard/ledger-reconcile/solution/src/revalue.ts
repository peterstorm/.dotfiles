// Month-end revaluation: foreign-currency balances restated at the closing rate, the
// difference booked as an unrealised exchange gain or loss.
import { accountOf } from './accounts.ts';
import { checkHeader, type JournalError } from './journal.ts';
import { rateOn } from './fx.ts';
import { appendEntry, debitBalance, type Ledger, type PostedLine, totalsByAccount, ZERO_TOTALS } from './ledger.ts';
import { BASE_CURRENCY, toBase } from './money.ts';
import { err, ok, type Result } from './result.ts';

export type RevaluationInput = Readonly<{ id: string; date: string; fxAccount: string }>;

export type RevaluationError = JournalError | { kind: 'bad-fx-account'; account: string };

// revalue: LEDGER with a revaluation entry INPUT.id dated INPUT.date, memo
// "FX revaluation <date>".
//
// The accounts revalued are the monetary accounts kept in a foreign currency that have a
// line in an entry dated on or before the date, in code order. Each one's foreign balance
// is converted at the rate in force on the date (rateOn), and the adjustment is that
// converted balance minus the account's base balance, both taken as debit-minus-credit
// figures over the entries dated on or before the date. A positive adjustment is a debit
// line on the account, a negative one a credit line, of the adjustment's size in base and
// amount 0; a zero adjustment adds no line. One last line takes the net of all the
// adjustments to INPUT.fxAccount (an income or expense account): a positive net (a gain) is
// a credit, a negative net (a loss) a debit, zero adds no line.
//
// When no account needs an adjustment, nothing is posted and LEDGER is returned as it was,
// so revaluing the same date twice posts the second time only if something changed.
export const revalue = (ledger: Ledger, input: RevaluationInput): Result<Ledger, RevaluationError> => {
  const date = checkHeader(ledger, input.id, input.date);
  if (!date.ok) return date;
  const fx = accountOf(ledger.chart, input.fxAccount);
  if (fx === undefined || (fx.type !== 'income' && fx.type !== 'expense')) {
    return err({ kind: 'bad-fx-account', account: input.fxAccount });
  }
  const posted = totalsByAccount(ledger, { to: date.value });
  const lines: PostedLine[] = [];
  let net = 0;
  for (const account of ledger.chart.accounts.values()) {
    if (account.currency === BASE_CURRENCY || !account.monetary || !posted.has(account.code)) continue;
    const rate = rateOn(ledger.rates, account.currency, date.value);
    if (!rate.ok) return err({ kind: 'fx', error: rate.error });
    const balance = debitBalance(posted.get(account.code) ?? ZERO_TOTALS);
    const adjustment = toBase(balance.amount, account.currency, rate.value) - balance.base;
    if (adjustment === 0) continue;
    lines.push({ account: account.code, side: adjustment > 0 ? 'debit' : 'credit', amount: 0, base: Math.abs(adjustment) });
    net += adjustment;
  }
  if (lines.length === 0) return ok(ledger);
  if (net !== 0) lines.push({ account: fx.code, side: net > 0 ? 'credit' : 'debit', amount: 0, base: Math.abs(net) });
  return ok(
    appendEntry(ledger, {
      id: input.id,
      date: date.value,
      memo: `FX revaluation ${date.value}`,
      kind: 'revaluation',
      reverses: null,
      lines,
    }),
  );
};
