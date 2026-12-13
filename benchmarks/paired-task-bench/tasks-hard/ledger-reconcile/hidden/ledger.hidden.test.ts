import { describe, expect as bunExpect, test } from 'bun:test';
import { type AccountRow, type Chart, descendants, parseChart } from '../src/accounts.ts';
import { buildRateTable, type Quote, rateOn, type RateTable } from '../src/fx.ts';
import { type EntryInput, lock, post, reverse } from '../src/journal.ts';
import { balanceOf, type Ledger, openLedger } from '../src/ledger.ts';
import { parseRate, toBase } from '../src/money.ts';
import { balanceSheet, incomeStatement, renderIncomeStatement, trialBalance } from '../src/reports.ts';
import type { Result } from '../src/result.ts';
import { revalue } from '../src/revalue.ts';

// Bun's equality tells -0 from 0; no rule fixes the sign of a zero, so every value is
// compared with its zeros made positive.
const clean = (v: unknown): unknown => {
  if (typeof v === 'number') return v === 0 ? 0 : v;
  if (Array.isArray(v)) return v.map(clean);
  if (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
  }
  return v;
};
const expect = (actual: unknown) => bunExpect(clean(actual));

const must = <T, E>(r: Result<T, E>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
const chartOf = (rows: AccountRow[]): Chart => must(parseChart(rows));
const ratesOf = (quotes: Quote[]): RateTable => must(buildRateTable(quotes));
const postAll = (ledger: Ledger, entries: EntryInput[]): Ledger => entries.reduce((l, e) => must(post(l, e)), ledger);
const micros = (text: string): bigint => must(parseRate(text)).micros;

// ---------------------------------------------------------------- the March close (FIN-311)

const marchChart = chartOf([
  { code: '1000', name: 'Assets', type: 'asset' },
  { code: '1100', name: 'Current assets', type: 'asset', parent: '1000' },
  { code: '1110', name: 'Bank USD', type: 'asset', parent: '1100' },
  { code: '1120', name: 'Bank EUR', type: 'asset', currency: 'EUR', parent: '1100' },
  { code: '1130', name: 'Receivables GBP', type: 'asset', currency: 'GBP', parent: '1100' },
  { code: '1500', name: 'Prepaid rent', type: 'asset', parent: '1100' },
  { code: '1200', name: 'Fixed assets', type: 'asset', parent: '1000' },
  { code: '1210', name: 'Equipment', type: 'asset', parent: '1200' },
  { code: '2000', name: 'Liabilities', type: 'liability' },
  { code: '2100', name: 'Payables', type: 'liability', parent: '2000' },
  { code: '2110', name: 'Payables EUR', type: 'liability', currency: 'EUR', parent: '2100' },
  { code: '2120', name: 'Payables JPY', type: 'liability', currency: 'JPY', parent: '2100' },
  { code: '2200', name: 'Customer deposits EUR', type: 'liability', currency: 'EUR', parent: '2000', monetary: false },
  { code: '3000', name: 'Equity', type: 'equity' },
  { code: '3100', name: 'Share capital', type: 'equity', parent: '3000' },
  { code: '4000', name: 'Income', type: 'income' },
  { code: '4100', name: 'Sales', type: 'income', parent: '4000' },
  { code: '7900', name: 'Unrealised FX gain/loss', type: 'income', parent: '4000' },
  { code: '6000', name: 'Expenses', type: 'expense' },
  { code: '6100', name: 'Consulting', type: 'expense', parent: '6000' },
  { code: '6200', name: 'Rent', type: 'expense', parent: '6000' },
]);

const marchRates = ratesOf([
  { currency: 'EUR', date: '2026-02-27', rate: '1.08' },
  { currency: 'GBP', date: '2026-02-27', rate: '1.26' },
  { currency: 'JPY', date: '2026-02-27', rate: '0.0067' },
  { currency: 'EUR', date: '2026-03-16', rate: '1.10' },
  { currency: 'EUR', date: '2026-03-31', rate: '1.09' },
  { currency: 'GBP', date: '2026-03-31', rate: '1.25' },
  { currency: 'JPY', date: '2026-03-31', rate: '0.0065' },
]);

const marchEntries: EntryInput[] = [
  { id: 'JE-1', date: '2026-03-02', memo: 'Share capital paid in', lines: [{ account: '1110', debit: '50000.00' }, { account: '3100', credit: '50000.00' }] },
  { id: 'JE-2', date: '2026-03-03', memo: 'Buy EUR', lines: [{ account: '1120', debit: '20000.00' }, { account: '1110', credit: '21600.00' }] },
  { id: 'JE-3', date: '2026-03-05', memo: 'Laptops', lines: [{ account: '1210', debit: '4000.00' }, { account: '1110', credit: '4000.00' }] },
  { id: 'JE-4', date: '2026-03-06', memo: 'Rent paid ahead', lines: [{ account: '1500', debit: '1200.00' }, { account: '1110', credit: '1200.00' }] },
  { id: 'JE-5', date: '2026-03-10', memo: 'Invoice 1001, Hargreaves Ltd', lines: [{ account: '1130', debit: '8000.00', base: '10080.00' }, { account: '4100', credit: '10080.00' }] },
  { id: 'JE-6', date: '2026-03-16', memo: 'Deposit from Müller GmbH', lines: [{ account: '1120', debit: '3000.00' }, { account: '2200', credit: '3000.00' }] },
  { id: 'JE-7', date: '2026-03-20', memo: 'Consulting, Duval SARL', lines: [{ account: '6100', debit: '5475.00' }, { account: '2110', credit: '5000.00', base: '5475.00' }] },
  { id: 'JE-8', date: '2026-03-25', memo: 'Tokyo office rent', lines: [{ account: '6200', debit: '3350.00' }, { account: '2120', credit: '500000', base: '3350.00' }] },
  { id: 'JE-9', date: '2026-03-25', memo: 'Tokyo office rent', lines: [{ account: '6200', debit: '3350.00' }, { account: '2120', credit: '500000', base: '3350.00' }] },
  { id: 'JE-10', date: '2026-03-31', memo: 'Part payment, Duval SARL', lines: [{ account: '2110', debit: '2000.00' }, { account: '1120', credit: '2000.00' }] },
];

const marchClose = (): Ledger => {
  let ledger = postAll(openLedger(marchChart, marchRates), marchEntries);
  ledger = must(reverse(ledger, { id: 'REV-1', date: '2026-03-31', reverses: 'JE-9' }));
  return must(revalue(ledger, { id: 'FXR-2026-03', date: '2026-03-31', fxAccount: '7900' }));
};

describe('FIN-311: the March close matches finance', () => {
  const ledger = marchClose();

  test('the revaluation entry', () => {
    const entry = ledger.entries.at(-1);
    expect(entry?.id).toBe('FXR-2026-03');
    expect(entry?.kind).toBe('revaluation');
    expect(entry?.memo).toBe('FX revaluation 2026-03-31');
    expect(entry?.lines).toEqual([
      { account: '1120', side: 'debit', amount: 0, base: 17000 },
      { account: '1130', side: 'credit', amount: 0, base: 8000 },
      { account: '2110', side: 'debit', amount: 0, base: 2500 },
      { account: '2120', side: 'debit', amount: 0, base: 10000 },
      { account: '7900', side: 'credit', amount: 0, base: 21500 },
    ]);
  });

  test('the trial balance', () => {
    const tb = trialBalance(ledger, '2026-03-31');
    expect(tb.rows.map((r) => [r.code, r.amount, r.debit, r.credit])).toEqual([
      ['1110', 2320000, 2320000, 0],
      ['1120', 2100000, 2289000, 0],
      ['1130', 800000, 1000000, 0],
      ['1210', 400000, 400000, 0],
      ['1500', 120000, 120000, 0],
      ['2110', -300000, 0, 327000],
      ['2120', -500000, 0, 325000],
      ['2200', -300000, 0, 330000],
      ['3100', -5000000, 0, 5000000],
      ['4100', -1008000, 0, 1008000],
      ['6100', 547500, 547500, 0],
      ['6200', 335000, 335000, 0],
      ['7900', 0, 0, 21500],
    ]);
    expect(tb.totalDebit).toBe(7011500);
    expect(tb.totalCredit).toBe(7011500);
  });

  test('the income statement', () => {
    const is = incomeStatement(ledger, '2026-03-01', '2026-03-31');
    expect(is.income.rows.map((r) => [r.code, r.depth, r.amount])).toEqual([
      ['4000', 0, 1029500],
      ['4100', 1, 1008000],
      ['7900', 1, 21500],
    ]);
    expect(is.income.total).toBe(1029500);
    expect(is.expenses.total).toBe(882500);
    expect(is.netIncome).toBe(147000);
  });

  test('the balance sheet balances', () => {
    const bs = balanceSheet(ledger, '2026-03-31');
    expect(bs.assets.rows.map((r) => [r.code, r.amount])).toEqual([
      ['1000', 6129000],
      ['1100', 5729000],
      ['1110', 2320000],
      ['1120', 2289000],
      ['1130', 1000000],
      ['1500', 120000],
      ['1200', 400000],
      ['1210', 400000],
    ]);
    expect(bs.liabilities.rows.map((r) => [r.code, r.amount])).toEqual([
      ['2000', 982000],
      ['2100', 652000],
      ['2110', 327000],
      ['2120', 325000],
      ['2200', 330000],
    ]);
    expect(bs.equity.rows.at(-1)).toEqual({ code: '', name: 'Current earnings', depth: 0, amount: 147000 });
    expect(bs.assets.total).toBe(6129000);
    expect(bs.liabilities.total).toBe(982000);
    expect(bs.equity.total).toBe(5147000);
    expect(bs.balanced).toBe(true);
  });

  test('the rendered income statement', () => {
    expect(renderIncomeStatement(incomeStatement(ledger, '2026-03-01', '2026-03-31'))).toBe(
      [
        'Income statement 2026-03-01 to 2026-03-31',
        'Income',
        '  4000 Income                                     10295.00',
        '    4100 Sales                                    10080.00',
        '    7900 Unrealised FX gain/loss                    215.00',
        'Total income                                      10295.00',
        'Expenses',
        '  6000 Expenses                                    8825.00',
        '    6100 Consulting                                5475.00',
        '    6200 Rent                                      3350.00',
        'Total expenses                                     8825.00',
        'Net income                                         1470.00',
      ].join('\n'),
    );
  });

  test('every foreign monetary account sits at the closing rate', () => {
    expect(balanceOf(ledger, '1120', '2026-03-31')).toEqual({ amount: 2100000, base: 2289000 });
    expect(balanceOf(ledger, '2110', '2026-03-31')).toEqual({ amount: 300000, base: 327000 });
    expect(balanceOf(ledger, '2120', '2026-03-31')).toEqual({ amount: 500000, base: 325000 });
    // Non-monetary: stays at the rate of the day it was received (2026-03-16, 1.10).
    expect(balanceOf(ledger, '2200', '2026-03-31')).toEqual({ amount: 300000, base: 330000 });
  });
});

// ---------------------------------------------------------------- rates in force

describe('rateOn: the latest quote on or before the date', () => {
  const table = ratesOf([
    { currency: 'EUR', date: '2026-01-20', rate: '1.3' },
    { currency: 'EUR', date: '2026-01-01', rate: '1.1' },
    { currency: 'GBP', date: '2026-01-05', rate: '1.25' },
    { currency: 'EUR', date: '2026-01-10', rate: '1.2' },
  ]);

  test.each([
    ['2026-01-01', '1.1'],
    ['2026-01-09', '1.1'],
    ['2026-01-10', '1.2'],
    ['2026-01-19', '1.2'],
    ['2026-01-20', '1.3'],
    ['2026-12-31', '1.3'],
  ])('EUR on %s is %s', (date, rate) => {
    expect(must(rateOn(table, 'EUR', date)).micros).toBe(micros(rate));
  });

  test('a quote takes effect on its own date for a currency with a single quote', () => {
    expect(must(rateOn(table, 'GBP', '2026-01-05')).micros).toBe(micros('1.25'));
  });

  test('before the first quote there is no rate', () => {
    expect(rateOn(table, 'EUR', '2025-12-31')).toEqual({ ok: false, error: { kind: 'no-rate', currency: 'EUR', date: '2025-12-31' } });
    expect(rateOn(table, 'GBP', '2026-01-04')).toEqual({ ok: false, error: { kind: 'no-rate', currency: 'GBP', date: '2026-01-04' } });
    expect(rateOn(table, 'JPY', '2026-01-10')).toEqual({ ok: false, error: { kind: 'no-rate', currency: 'JPY', date: '2026-01-10' } });
  });

  test('the base currency is always one', () => {
    expect(must(rateOn(table, 'USD', '1999-01-01')).micros).toBe(1_000_000n);
  });

  test('every day of a long run of daily quotes finds its own quote', () => {
    const quotes: Quote[] = [];
    const day = (i: number) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
    for (let i = 0; i < 1500; i += 1) quotes.push({ currency: 'EUR', date: day(i), rate: `1.${String(i).padStart(4, '0')}` });
    const long = ratesOf(quotes.reverse());
    for (let i = 0; i < 1500; i += 1) {
      expect(must(rateOn(long, 'EUR', day(i))).micros).toBe(micros(`1.${String(i).padStart(4, '0')}`));
    }
  });

  test('a line posted on a quote date converts at that day’s quote', () => {
    const chart = chartOf([
      { code: '1000', name: 'Bank EUR', type: 'asset', currency: 'EUR' },
      { code: '2000', name: 'Loan EUR', type: 'liability', currency: 'EUR' },
    ]);
    const l = must(post(openLedger(chart, table), { id: 'A', date: '2026-01-10', memo: '', lines: [{ account: '1000', debit: '100.00' }, { account: '2000', credit: '100.00' }] }));
    expect(l.entries[0]?.lines.map((x) => x.base)).toEqual([12000, 12000]);
    const before = post(openLedger(chart, table), { id: 'B', date: '2025-12-31', memo: '', lines: [{ account: '1000', debit: '1.00' }, { account: '2000', credit: '1.00' }] });
    expect(before).toEqual({ ok: false, error: { kind: 'fx', error: { kind: 'no-rate', currency: 'EUR', date: '2025-12-31' } } });
  });
});

// ---------------------------------------------------------------- revaluation

describe('revalue', () => {
  const chart = chartOf([
    { code: '1010', name: 'Bank USD', type: 'asset' },
    { code: '1020', name: 'Bank EUR', type: 'asset', currency: 'EUR' },
    { code: '1030', name: 'Bank GBP', type: 'asset', currency: 'GBP' },
    { code: '1040', name: 'Prepaid EUR', type: 'asset', currency: 'EUR', monetary: false },
    { code: '2010', name: 'Payables EUR', type: 'liability', currency: 'EUR' },
    { code: '2020', name: 'Payables JPY', type: 'liability', currency: 'JPY' },
    { code: '3000', name: 'Capital', type: 'equity' },
    { code: '6000', name: 'Expenses', type: 'expense' },
    { code: '7900', name: 'FX gain/loss', type: 'income' },
  ]);
  const rates = ratesOf([
    { currency: 'EUR', date: '2026-01-01', rate: '1.10' },
    { currency: 'EUR', date: '2026-01-31', rate: '1.20' },
    { currency: 'EUR', date: '2026-02-28', rate: '1.00' },
    { currency: 'JPY', date: '2026-01-01', rate: '0.0067' },
  ]);
  const base = openLedger(chart, rates);
  const payable = (amount: string, extra: Partial<EntryInput> = {}): EntryInput => ({
    id: 'P',
    date: '2026-01-05',
    memo: 'bill',
    lines: [{ account: '6000', debit: (Number(amount) * 1.1).toFixed(2) }, { account: '2010', credit: amount }],
    ...extra,
  });

  test('a foreign payable that grows in base is a loss: the payable is credited', () => {
    const l = must(revalue(postAll(base, [payable('1000.00')]), { id: 'R', date: '2026-01-31', fxAccount: '7900' }));
    expect(l.entries.at(-1)?.lines).toEqual([
      { account: '2010', side: 'credit', amount: 0, base: 10000 },
      { account: '7900', side: 'debit', amount: 0, base: 10000 },
    ]);
    expect(balanceOf(l, '2010', '2026-01-31')).toEqual({ amount: 100000, base: 120000 });
    expect(balanceOf(l, '7900', '2026-01-31').base).toBe(-10000);
  });

  test('a foreign payable that shrinks in base is a gain: the payable is debited', () => {
    const l = must(revalue(postAll(base, [payable('1000.00')]), { id: 'R', date: '2026-02-28', fxAccount: '7900' }));
    expect(l.entries.at(-1)?.lines).toEqual([
      { account: '2010', side: 'debit', amount: 0, base: 10000 },
      { account: '7900', side: 'credit', amount: 0, base: 10000 },
    ]);
    expect(balanceOf(l, '2010', '2026-02-28')).toEqual({ amount: 100000, base: 100000 });
  });

  test('a foreign asset that grows in base is a gain', () => {
    const l0 = postAll(base, [{ id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1020', debit: '500.00' }, { account: '3000', credit: '550.00' }] }]);
    const l = must(revalue(l0, { id: 'R', date: '2026-01-31', fxAccount: '7900' }));
    expect(l.entries.at(-1)?.lines).toEqual([
      { account: '1020', side: 'debit', amount: 0, base: 5000 },
      { account: '7900', side: 'credit', amount: 0, base: 5000 },
    ]);
  });

  test('an asset and a payable of the same size net to zero: no FX line', () => {
    const l0 = postAll(base, [
      { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1020', debit: '1000.00' }, { account: '2010', credit: '1000.00' }] },
    ]);
    const l = must(revalue(l0, { id: 'R', date: '2026-01-31', fxAccount: '7900' }));
    expect(l.entries.at(-1)?.lines).toEqual([
      { account: '1020', side: 'debit', amount: 0, base: 10000 },
      { account: '2010', side: 'credit', amount: 0, base: 10000 },
    ]);
  });

  test('mixed: a payable gain and an asset gain add up, in code order', () => {
    const l0 = postAll(base, [
      { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1020', debit: '200.00' }, { account: '3000', credit: '220.00' }] },
      payable('700.00', { id: 'B' }),
    ]);
    const l = must(revalue(l0, { id: 'R', date: '2026-02-28', fxAccount: '7900' }));
    // 1020: 200 EUR at 1.00 = 200.00 against 220.00 → -20.00; 2010: -700 EUR = -700.00 against -770.00 → +70.00.
    expect(l.entries.at(-1)?.lines).toEqual([
      { account: '1020', side: 'credit', amount: 0, base: 2000 },
      { account: '2010', side: 'debit', amount: 0, base: 7000 },
      { account: '7900', side: 'credit', amount: 0, base: 5000 },
    ]);
  });

  test('a JPY payable rounds half to even and is adjusted in the right direction', () => {
    // 150 JPY at 0.0067 = 1.005 USD → 1.00 (half to even); booked at 1.10 → the payable shrinks by 0.10.
    const l0 = postAll(base, [{ id: 'J', date: '2026-01-05', memo: '', lines: [{ account: '6000', debit: '1.10' }, { account: '2020', credit: '150', base: '1.10' }] }]);
    const l = must(revalue(l0, { id: 'R', date: '2026-01-31', fxAccount: '7900' }));
    expect(l.entries.at(-1)?.lines).toEqual([
      { account: '2020', side: 'debit', amount: 0, base: 10 },
      { account: '7900', side: 'credit', amount: 0, base: 10 },
    ]);
    expect(balanceOf(l, '2020', '2026-01-31')).toEqual({ amount: 150, base: 100 });
  });

  test('revaluing the same date twice posts nothing the second time', () => {
    const l0 = postAll(base, [
      payable('1000.00'),
      { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1020', debit: '300.00' }, { account: '3000', credit: '330.00' }] },
    ]);
    const once = must(revalue(l0, { id: 'R1', date: '2026-01-31', fxAccount: '7900' }));
    const twice = must(revalue(once, { id: 'R2', date: '2026-01-31', fxAccount: '7900' }));
    expect(once.entries.length).toBe(3);
    expect(twice.entries.length).toBe(3);
  });

  test('non-monetary, base-currency, unused and later accounts are left alone', () => {
    const l0 = postAll(base, [
      { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1040', debit: '100.00' }, { account: '1010', credit: '110.00' }] },
      { id: 'B', date: '2026-02-05', memo: '', lines: [{ account: '1020', debit: '100.00' }, { account: '1010', credit: '120.00' }] },
    ]);
    const l = must(revalue(l0, { id: 'R', date: '2026-01-31', fxAccount: '7900' }));
    expect(l.entries.length).toBe(2);
  });

  test('a revaluation can be reversed, restoring the booked base', () => {
    const l0 = postAll(base, [payable('1000.00')]);
    const l1 = must(revalue(l0, { id: 'R', date: '2026-01-31', fxAccount: '7900' }));
    const l2 = must(reverse(l1, { id: 'RR', date: '2026-02-01', reverses: 'R' }));
    expect(balanceOf(l2, '2010', '2026-02-01')).toEqual({ amount: 100000, base: 110000 });
    expect(balanceOf(l2, '7900', '2026-02-01')).toEqual({ amount: 0, base: 0 });
  });

  test('errors', () => {
    const l0 = postAll(base, [payable('1000.00')]);
    expect(revalue(l0, { id: 'R', date: '2026-01-31', fxAccount: '1010' })).toEqual({ ok: false, error: { kind: 'bad-fx-account', account: '1010' } });
    expect(revalue(l0, { id: 'P', date: '2026-01-31', fxAccount: '7900' })).toEqual({ ok: false, error: { kind: 'duplicate-id', id: 'P' } });
    const locked = must(lock(l0, '2026-01-31'));
    expect(revalue(locked, { id: 'R', date: '2026-01-31', fxAccount: '7900' })).toEqual({
      ok: false,
      error: { kind: 'locked', date: '2026-01-31', lockedThrough: '2026-01-31' },
    });
  });
});

// ---------------------------------------------------------------- the account hierarchy

describe('descendants and roll-ups follow parent links at any depth', () => {
  const chart = chartOf([
    { code: '1000', name: 'Assets', type: 'asset' },
    { code: '1100', name: 'Current assets', type: 'asset', parent: '1000' },
    { code: '1110', name: 'Bank', type: 'asset', parent: '1100' },
    { code: '1111', name: 'Bank sub-account', type: 'asset', parent: '1110' },
    { code: '1150', name: 'Vehicles', type: 'asset', parent: '1200' },
    { code: '1200', name: 'Fixed assets', type: 'asset', parent: '1000' },
    { code: '1500', name: 'Prepayments', type: 'asset', parent: '1100' },
    { code: '3000', name: 'Capital', type: 'equity' },
    { code: '4000', name: 'Income', type: 'income' },
    { code: '4100', name: 'Sales', type: 'income', parent: '4000' },
    { code: '4110', name: 'Sales EU', type: 'income', parent: '4100' },
    { code: '7900', name: 'Other income', type: 'income', parent: '4000' },
    { code: '8000', name: 'Other', type: 'income' },
  ]);
  const codes = (code: string) => descendants(chart, code).map((a) => a.code);

  test('descendants', () => {
    expect(codes('1000')).toEqual(['1100', '1110', '1111', '1150', '1200', '1500']);
    expect(codes('1100')).toEqual(['1110', '1111', '1500']);
    expect(codes('1200')).toEqual(['1150']);
    expect(codes('1110')).toEqual(['1111']);
    expect(codes('1111')).toEqual([]);
    expect(codes('4000')).toEqual(['4100', '4110', '7900']);
    expect(codes('8000')).toEqual([]);
  });

  const ledger = postAll(openLedger(chart, ratesOf([])), [
    { id: 'A', date: '2026-01-02', memo: '', lines: [{ account: '1111', debit: '100.00' }, { account: '1150', debit: '20.00' }, { account: '1500', debit: '3.00' }, { account: '3000', credit: '123.00' }] },
    { id: 'B', date: '2026-01-03', memo: '', lines: [{ account: '1110', debit: '7.00' }, { account: '4110', credit: '5.00' }, { account: '7900', credit: '2.00' }] },
    { id: 'C', date: '2026-01-04', memo: '', lines: [{ account: '1100', debit: '1.00' }, { account: '8000', credit: '1.00' }] },
  ]);

  test('balance sheet roll-ups', () => {
    const bs = balanceSheet(ledger, '2026-01-31');
    expect(bs.assets.rows.map((r) => [r.code, r.depth, r.amount])).toEqual([
      ['1000', 0, 13100],
      ['1100', 1, 11100],
      ['1110', 2, 10700],
      ['1111', 3, 10000],
      ['1500', 2, 300],
      ['1200', 1, 2000],
      ['1150', 2, 2000],
    ]);
    expect(bs.assets.total).toBe(13100);
    expect(bs.balanced).toBe(true);
  });

  test('income statement roll-ups', () => {
    const is = incomeStatement(ledger, '2026-01-01', '2026-01-31');
    expect(is.income.rows.map((r) => [r.code, r.amount])).toEqual([
      ['4000', 700],
      ['4100', 500],
      ['4110', 500],
      ['7900', 200],
      ['8000', 100],
    ]);
    expect(is.income.total).toBe(800);
    expect(is.netIncome).toBe(800);
  });
});

// ---------------------------------------------------------------- behaviour that must not change

describe('regressions', () => {
  const chart = chartOf([
    { code: '1000', name: 'Bank USD', type: 'asset' },
    { code: '1010', name: 'Bank EUR', type: 'asset', currency: 'EUR' },
    { code: '2010', name: 'Payables EUR', type: 'liability', currency: 'EUR' },
    { code: '3000', name: 'Capital', type: 'equity' },
    { code: '6000', name: 'Expenses', type: 'expense' },
  ]);
  const rates = ratesOf([
    { currency: 'EUR', date: '2026-01-01', rate: '1.10' },
    { currency: 'EUR', date: '2026-01-20', rate: '1.30' },
  ]);
  const base = openLedger(chart, rates);

  test('a reversal keeps the original base whatever the rate on its date', () => {
    const l0 = postAll(base, [
      { id: 'A', date: '2026-01-05', memo: 'bill', lines: [{ account: '6000', debit: '110.00' }, { account: '2010', credit: '100.00' }] },
      { id: 'B', date: '2026-01-06', memo: 'fx', lines: [{ account: '1010', debit: '50.00' }, { account: '2010', credit: '50.00' }] },
    ]);
    const l1 = must(reverse(l0, { id: 'RA', date: '2026-01-25', reverses: 'A' }));
    const l2 = must(reverse(l1, { id: 'RB', date: '2026-01-25', reverses: 'B' }));
    expect(l2.entries[2]?.lines).toEqual([
      { account: '6000', side: 'credit', amount: 11000, base: 11000 },
      { account: '2010', side: 'debit', amount: 10000, base: 11000 },
    ]);
    expect(l2.entries[3]?.lines).toEqual([
      { account: '1010', side: 'credit', amount: 5000, base: 5500 },
      { account: '2010', side: 'debit', amount: 5000, base: 5500 },
    ]);
    expect(balanceOf(l2, '2010', '2026-01-31')).toEqual({ amount: 0, base: 0 });
  });

  test('reversal rules', () => {
    const l0 = postAll(base, [{ id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1000', debit: '1.00' }, { account: '3000', credit: '1.00' }] }]);
    expect(reverse(l0, { id: 'R', date: '2026-01-04', reverses: 'A' })).toEqual({ ok: false, error: { kind: 'reversal-before-original', id: 'A', date: '2026-01-04' } });
    expect(reverse(l0, { id: 'R', date: '2026-01-05', reverses: 'X' })).toEqual({ ok: false, error: { kind: 'not-found', id: 'X' } });
    const l1 = must(reverse(l0, { id: 'R', date: '2026-01-05', reverses: 'A' }));
    expect(reverse(l1, { id: 'R2', date: '2026-01-06', reverses: 'A' })).toEqual({ ok: false, error: { kind: 'already-reversed', id: 'A', by: 'R' } });
    expect(reverse(l1, { id: 'R2', date: '2026-01-06', reverses: 'R' })).toEqual({ ok: false, error: { kind: 'reversal-of-reversal', id: 'R' } });
  });

  test('posting rules', () => {
    expect(post(base, { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1000', debit: '1.00', base: '1.01' }, { account: '3000', credit: '1.00' }] })).toEqual({
      ok: false,
      error: { kind: 'bad-line', account: '1000', reason: 'base differs from amount on a base-currency account' },
    });
    const l = must(post(base, { id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '1010', debit: '100.00', base: '111.11' }, { account: '3000', credit: '111.11' }] }));
    expect(balanceOf(l, '1010', '2026-01-31')).toEqual({ amount: 10000, base: 11111 });
    expect(post(base, { id: 'A', date: '2026-02-30', memo: '', lines: [] })).toEqual({ ok: false, error: { kind: 'bad-date', date: '2026-02-30' } });
  });

  test('balanceOf is on the normal side', () => {
    const l = postAll(base, [{ id: 'A', date: '2026-01-05', memo: '', lines: [{ account: '6000', debit: '110.00' }, { account: '2010', credit: '100.00' }] }]);
    expect(balanceOf(l, '2010', '2026-01-31')).toEqual({ amount: 10000, base: 11000 });
    expect(balanceOf(l, '6000', '2026-01-31')).toEqual({ amount: 11000, base: 11000 });
    expect(balanceOf(l, '2010', '2026-01-04')).toEqual({ amount: 0, base: 0 });
  });

  test('conversion rounds half to even', () => {
    expect(toBase(1000, 'EUR', must(parseRate('1.0825')))).toBe(1082);
    expect(toBase(1000, 'EUR', must(parseRate('1.0835')))).toBe(1084);
    expect(toBase(-1000, 'EUR', must(parseRate('1.0825')))).toBe(-1082);
    expect(toBase(150, 'JPY', must(parseRate('0.0067')))).toBe(100);
    expect(toBase(450, 'JPY', must(parseRate('0.0067')))).toBe(302);
  });

  test('a lock never moves back', () => {
    const l = must(lock(must(lock(base, '2026-01-31')), '2026-01-15'));
    expect(l.lockedThrough).toBe('2026-01-31');
  });
});
