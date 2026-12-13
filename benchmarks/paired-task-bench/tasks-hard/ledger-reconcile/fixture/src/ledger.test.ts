import { describe, expect, test } from 'bun:test';
import { parseChart } from './accounts.ts';
import { buildRateTable } from './fx.ts';
import { lock, post, reverse } from './journal.ts';
import { balanceOf, type Ledger, openLedger } from './ledger.ts';
import { divRoundHalfEven, formatAmount, parseAmount, parseRate, toBase } from './money.ts';
import { trialBalance } from './reports.ts';
import type { Result } from './result.ts';

const must = <T, E>(r: Result<T, E>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

const chart = must(
  parseChart([
    { code: '1000', name: 'Bank USD', type: 'asset' },
    { code: '1010', name: 'Bank EUR', type: 'asset', currency: 'EUR' },
    { code: '3000', name: 'Capital', type: 'equity' },
    { code: '4000', name: 'Sales', type: 'income' },
  ]),
);
const rates = must(buildRateTable([{ currency: 'EUR', date: '2026-01-01', rate: '1.1' }]));
const fresh = (): Ledger => openLedger(chart, rates);

describe('money', () => {
  test('parses and formats minor units', () => {
    expect(must(parseAmount('1234.5', 'EUR'))).toBe(123450);
    expect(must(parseAmount('-0.05', 'USD'))).toBe(-5);
    expect(must(parseAmount('1200', 'JPY'))).toBe(1200);
    expect(parseAmount('1.5', 'JPY').ok).toBe(false);
    expect(parseAmount('1,000.00', 'USD').ok).toBe(false);
    expect(formatAmount(123450, 'EUR')).toBe('1234.50');
    expect(formatAmount(-5, 'USD')).toBe('-0.05');
  });
  test('rounds half to even', () => {
    expect(divRoundHalfEven(5n, 2n)).toBe(2n);
    expect(divRoundHalfEven(7n, 2n)).toBe(4n);
    expect(divRoundHalfEven(-5n, 2n)).toBe(-2n);
    expect(toBase(1000, 'EUR', must(parseRate('1.0825')))).toBe(1082); // 10.825 USD
  });
});

describe('journal', () => {
  test('posts a balanced entry and converts a foreign line', () => {
    const l = must(post(fresh(), { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1010', debit: '100.00' }, { account: '3000', credit: '110.00' }] }));
    expect(balanceOf(l, '1010', '2026-01-31')).toEqual({ amount: 10000, base: 11000 });
    expect(balanceOf(l, '3000', '2026-01-31')).toEqual({ amount: 11000, base: 11000 });
  });
  test('refuses an unbalanced entry', () => {
    const r = post(fresh(), { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1000', debit: '10.00' }, { account: '3000', credit: '9.99' }] });
    expect(r).toEqual({ ok: false, error: { kind: 'unbalanced', id: 'A', debit: 1000, credit: 999 } });
  });
  test('a reversal mirrors the original', () => {
    let l = must(post(fresh(), { id: 'A', date: '2026-01-05', memo: 'sale', lines: [{ account: '1000', debit: '10.00' }, { account: '4000', credit: '10.00' }] }));
    l = must(reverse(l, { id: 'R', date: '2026-01-06', reverses: 'A' }));
    expect(l.entries[1]?.memo).toBe('Reversal of A: sale');
    expect(balanceOf(l, '1000', '2026-01-31')).toEqual({ amount: 0, base: 0 });
    expect(reverse(l, { id: 'R2', date: '2026-01-07', reverses: 'A' }).ok).toBe(false);
  });
  test('a locked period refuses postings', () => {
    const l = must(lock(fresh(), '2026-01-31'));
    const r = post(l, { id: 'A', date: '2026-01-31', memo: '', lines: [{ account: '1000', debit: '1.00' }, { account: '3000', credit: '1.00' }] });
    expect(r.ok).toBe(false);
  });
});

test('the trial balance balances', () => {
  const l = must(post(fresh(), { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1010', debit: '100.00' }, { account: '3000', credit: '110.00' }] }));
  const tb = trialBalance(l, '2026-01-31');
  expect(tb.rows.map((r) => r.code)).toEqual(['1010', '3000']);
  expect(tb.totalDebit).toBe(11000);
  expect(tb.totalCredit).toBe(11000);
});
