The ledger is in `src/`: money and conversion (`money.ts`), exchange rates (`fx.ts`), the chart of accounts (`accounts.ts`), the ledger value and its queries (`ledger.ts`), posting, reversal and period locks (`journal.ts`), month-end revaluation (`revalue.ts`) and the reports (`reports.ts`). The rules each function follows are written in its doc comment. Read the code before changing it.

**FIN-311: March close does not match finance's workbook.**

We closed March with `bun examples/march-close.ts`. It posts March's entries JE-1 to JE-10, reverses JE-9 (the Tokyo rent was posted twice) as REV-1 on 2026-03-31, runs the month-end FX revaluation for 2026-03-31 into account 7900, and prints the trial balance, the March income statement and the balance sheet. Finance recomputed every figure by hand from the rules in the doc comments. Their figures are right. Ours are not (all amounts in USD):

| Figure | Report printed | Finance |
|---|---|---|
| 1120 Bank EUR (21,000.00 EUR) | 23100.00 | 22890.00 |
| 1130 Receivables GBP (8,000.00 GBP) | 10080.00 | 10000.00 |
| 2110 Payables EUR (3,000.00 EUR) | 3250.00 | 3270.00 |
| 2120 Payables JPY (500,000 JPY) | 3350.00 | 3250.00 |
| 2200 Customer deposits EUR (3,000.00 EUR, non-monetary) | 3240.00 | 3300.00 |
| 7900 Unrealised FX gain/loss | 485.00 | 215.00 (a gain) |
| Total income | 10080.00 | 10295.00 |
| Net income for March | 1255.00 | 1470.00 |
| 1100 Current assets | 56380.00 | 57290.00 |
| Trial balance totals | 70405.00 | 70115.00 |
| Balance sheet | `OUT OF BALANCE BY 485.00` | balances: assets and liabilities plus equity both 61290.00 |

Finance's revaluation entry FXR-2026-03 has these lines, in this order: debit 1120 170.00, credit 1130 80.00, debit 2110 25.00, debit 2120 100.00, credit 7900 215.00.

Find and fix the causes. There is more than one, and `reports.ts` is where everyone looked first. Other tools call every module directly (`rateOn`, `post`, `reverse`, `revalue`, `descendants`, `balanceOf` and the rest), so fix each defect in the function where it lives, so that the function does what its doc comment says. Do not compensate in `reports.ts` or in the example. Keep every export, signature, error shape and documented behaviour as it is. The other rules are already right. The existing tests are in `src/ledger.test.ts`; run them with `bun test`.
