// The reports finance reads at month end: the trial balance, the income statement and the
// balance sheet, as data and as text. Every figure here is in the base currency unless a
// field says otherwise.
import { type AccountType, type Account, childrenOf, descendants, onNormalSide, roots } from './accounts.ts';
import type { IsoDate } from './dates.ts';
import { debitBalance, type Ledger, type Totals, totalsByAccount, ZERO_TOTALS } from './ledger.ts';
import { BASE_CURRENCY, type Currency, formatAmount, type Minor } from './money.ts';

export type TrialBalanceRow = Readonly<{
  code: string;
  name: string;
  currency: Currency;
  // The balance in the account's own currency, debit-minus-credit.
  amount: Minor;
  // The base balance, on whichever side it falls; the other side is 0.
  debit: Minor;
  credit: Minor;
}>;

export type TrialBalance = Readonly<{ asOf: IsoDate; rows: readonly TrialBalanceRow[]; totalDebit: Minor; totalCredit: Minor }>;

// trialBalance: every account whose balance over the entries dated on or before AS_OF is
// not zero (in its own currency or in base), in code order.
export const trialBalance = (ledger: Ledger, asOf: IsoDate): TrialBalance => {
  const totals = totalsByAccount(ledger, { to: asOf });
  const rows: TrialBalanceRow[] = [];
  for (const account of ledger.chart.accounts.values()) {
    const balance = debitBalance(totals.get(account.code) ?? ZERO_TOTALS);
    if (balance.amount === 0 && balance.base === 0) continue;
    rows.push({
      code: account.code,
      name: account.name,
      currency: account.currency,
      amount: balance.amount,
      debit: Math.max(balance.base, 0),
      credit: Math.max(-balance.base, 0),
    });
  }
  return {
    asOf,
    rows,
    totalDebit: rows.reduce((s, r) => s + r.debit, 0),
    totalCredit: rows.reduce((s, r) => s + r.credit, 0),
  };
};

// A statement row: an account and its rolled-up base balance (its own lines plus those of
// every account below it), on the normal side of the section's account type. DEPTH is 0
// for a top-level account, 1 for its children, and so on.
export type StatementRow = Readonly<{ code: string; name: string; depth: number; amount: Minor }>;

// A section lists every account of one type, each top-level account followed by its
// children (in code order, depth first). TOTAL is the sum of the top-level rows.
export type Section = Readonly<{ title: string; rows: readonly StatementRow[]; total: Minor }>;

const section = (ledger: Ledger, totals: ReadonlyMap<string, Totals>, type: AccountType, title: string): Section => {
  const own = (code: string): Minor => debitBalance(totals.get(code) ?? ZERO_TOTALS).base;
  const rolledUp = (account: Account): Minor =>
    onNormalSide(type, descendants(ledger.chart, account.code).reduce((sum, a) => sum + own(a.code), own(account.code)));
  const rows: StatementRow[] = [];
  const walk = (account: Account, depth: number): void => {
    rows.push({ code: account.code, name: account.name, depth, amount: rolledUp(account) });
    for (const child of childrenOf(ledger.chart, account.code)) walk(child, depth + 1);
  };
  const top = roots(ledger.chart, type);
  for (const account of top) walk(account, 0);
  return { title, rows, total: top.reduce((sum, a) => sum + rolledUp(a), 0) };
};

export type IncomeStatement = Readonly<{ from: IsoDate; to: IsoDate; income: Section; expenses: Section; netIncome: Minor }>;

// incomeStatement: income and expenses over the entries dated FROM to TO, both inclusive.
// Net income is total income minus total expenses.
export const incomeStatement = (ledger: Ledger, from: IsoDate, to: IsoDate): IncomeStatement => {
  const totals = totalsByAccount(ledger, { from, to });
  const income = section(ledger, totals, 'income', 'Income');
  const expenses = section(ledger, totals, 'expense', 'Expenses');
  return { from, to, income, expenses, netIncome: income.total - expenses.total };
};

export type BalanceSheet = Readonly<{
  asOf: IsoDate;
  assets: Section;
  liabilities: Section;
  // The equity accounts, then a "Current earnings" row (code "", depth 0): the net income
  // of every entry dated on or before AS_OF, since no closing entries are posted.
  equity: Section;
  // Whether total assets equal total liabilities plus total equity.
  balanced: boolean;
}>;

export const balanceSheet = (ledger: Ledger, asOf: IsoDate): BalanceSheet => {
  const totals = totalsByAccount(ledger, { to: asOf });
  const assets = section(ledger, totals, 'asset', 'Assets');
  const liabilities = section(ledger, totals, 'liability', 'Liabilities');
  const ownEquity = section(ledger, totals, 'equity', 'Equity');
  const earnings = section(ledger, totals, 'income', 'Income').total - section(ledger, totals, 'expense', 'Expenses').total;
  const equity: Section = {
    title: ownEquity.title,
    rows: [...ownEquity.rows, { code: '', name: 'Current earnings', depth: 0, amount: earnings }],
    total: ownEquity.total + earnings,
  };
  return { asOf, assets, liabilities, equity, balanced: assets.total === liabilities.total + equity.total };
};

const money = (amount: Minor): string => formatAmount(amount, BASE_CURRENCY).padStart(14);
const row = (label: string, amount: Minor): string => `${label.padEnd(44)}${money(amount)}`;

const renderSection = (s: Section): string[] => [
  s.title,
  ...s.rows.map((r) => row(`${'  '.repeat(r.depth + 1)}${r.code === '' ? '' : `${r.code} `}${r.name}`, r.amount)),
  row(`Total ${s.title.toLowerCase()}`, s.total),
];

export const renderTrialBalance = (tb: TrialBalance): string =>
  [
    `Trial balance as of ${tb.asOf}`,
    ...tb.rows.map(
      (r) =>
        `${`${r.code} ${r.name}`.padEnd(32)}${`${formatAmount(r.amount, r.currency)} ${r.currency}`.padStart(18)}${money(r.debit)}${money(r.credit)}`,
    ),
    `${'Total'.padEnd(50)}${money(tb.totalDebit)}${money(tb.totalCredit)}`,
  ].join('\n');

export const renderIncomeStatement = (s: IncomeStatement): string =>
  [`Income statement ${s.from} to ${s.to}`, ...renderSection(s.income), ...renderSection(s.expenses), row('Net income', s.netIncome)].join('\n');

export const renderBalanceSheet = (s: BalanceSheet): string => {
  const lines = [
    `Balance sheet as of ${s.asOf}`,
    ...renderSection(s.assets),
    ...renderSection(s.liabilities),
    ...renderSection(s.equity),
    row('Total liabilities and equity', s.liabilities.total + s.equity.total),
  ];
  if (!s.balanced) lines.push(row('OUT OF BALANCE BY', s.assets.total - s.liabilities.total - s.equity.total));
  return lines.join('\n');
};
