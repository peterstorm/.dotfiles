// The March 2026 close as finance ran it: `bun examples/march-close.ts`.
import { parseChart } from '../src/accounts.ts';
import { buildRateTable } from '../src/fx.ts';
import { type EntryInput, post, reverse } from '../src/journal.ts';
import { type Ledger, openLedger } from '../src/ledger.ts';
import { balanceSheet, incomeStatement, renderBalanceSheet, renderIncomeStatement, renderTrialBalance, trialBalance } from '../src/reports.ts';
import { type Result } from '../src/result.ts';
import { revalue } from '../src/revalue.ts';

const must = <T, E>(r: Result<T, E>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

export const chart = must(
  parseChart([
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
  ]),
);

export const rates = must(
  buildRateTable([
    { currency: 'EUR', date: '2026-02-27', rate: '1.08' },
    { currency: 'GBP', date: '2026-02-27', rate: '1.26' },
    { currency: 'JPY', date: '2026-02-27', rate: '0.0067' },
    { currency: 'EUR', date: '2026-03-16', rate: '1.10' },
    { currency: 'EUR', date: '2026-03-31', rate: '1.09' },
    { currency: 'GBP', date: '2026-03-31', rate: '1.25' },
    { currency: 'JPY', date: '2026-03-31', rate: '0.0065' },
  ]),
);

export const entries: EntryInput[] = [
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

export const marchClose = (): Ledger => {
  let ledger = openLedger(chart, rates);
  for (const entry of entries) ledger = must(post(ledger, entry));
  // JE-9 was the rent posted twice.
  ledger = must(reverse(ledger, { id: 'REV-1', date: '2026-03-31', reverses: 'JE-9' }));
  ledger = must(revalue(ledger, { id: 'FXR-2026-03', date: '2026-03-31', fxAccount: '7900' }));
  return ledger;
};

if (import.meta.main) {
  const ledger = marchClose();
  const reports = [
    renderTrialBalance(trialBalance(ledger, '2026-03-31')),
    renderIncomeStatement(incomeStatement(ledger, '2026-03-01', '2026-03-31')),
    renderBalanceSheet(balanceSheet(ledger, '2026-03-31')),
  ];
  process.stdout.write(`${reports.join('\n\n')}\n`);
}
