The invoice calculator is in `src/`: fixed-point helpers (`money.ts`), lines (`lines.ts`), tax codes (`tax.ts`), the invoice itself (`invoice.ts`) and its text (`render.ts`). It is old code with deliberate quirks, each marked `QUIRK(...)` in a comment. Customers reconcile against them, so they stay exactly as they are. Read the code before changing it: `buildInvoice`'s doc comment lists its steps in order. Two tickets:

**INV-40: tiered tax codes.** A tax row may give `tiers` instead of `rate`: `{ code: 'LUX', tiers: [{ upTo: '1000.00', rate: '10' }, { upTo: '5000.00', rate: '20' }, { rate: '30' }] }`.

- A row has exactly one of `rate` and `tiers`.
- `tiers` is non-empty. Every tier except the last has an `upTo`: an amount with at most two decimals, above zero, and each one greater than the one before. The last tier has no `upTo`.
- Each tier's `rate` follows the same rule as a flat rate.
- `parseTaxTable` reports any breach as `{ kind: 'bad-tax-code', code, reason }`, with `code` the row's code and any reason text.
- A tiered code taxes a group's base (after the settlement discount, as today) in slices. The part up to the first `upTo` is taxed at the first rate, the part from there up to the second `upTo` at the second rate, and so on. The rest is taxed at the last rate. The exact sum of the slices is rounded half to even once for the whole group, never per slice (QUIRK INV-12 applies as it does to flat codes).
- A negative base is taxed as minus the tax on its absolute value.
- Exempt and reverse-charge customers still pay 0.
- A tiered code works anywhere a flat one does, including as the default tax code.
- In the invoice text, where a flat code shows its rate (`Tax STD 21% on 10,00: 2,10`), a tiered code shows the word `tiered`: `Tax LUX tiered on 1.500,00: 200,00`.
- Flat codes behave exactly as before.

**INV-41: credit notes.** Add `src/credit-note.ts`, exporting `creditNote(invoice, table, request, earlier)` and the types `CreditRequest`, `CreditNote` and `CreditError` described below. It returns a `Result<CreditNote, CreditError>` (the `Result` in `src/result.ts`):

- `invoice` is an `Invoice` from `buildInvoice` and `table` is the `TaxTable` it was built with.
- `request` is `{ number: string; lines: { line: number; quantity: string }[] }`. `line` is the 1-based position in `invoice.lines`. `quantity` is how much of that line to credit, a decimal like the line quantities.
- `earlier` holds the credit notes already issued for this invoice, in any order.
- A `CreditNote` has these fields:
  - `number`: the request's number.
  - `invoiceNumber`: the invoice's number.
  - `lines`: an array of `{ line, sku, quantity, net }`, where `quantity` is the quantity this note credits as the request gives it, so positive, in thousandths (`'1'` is `1000`).
  - `taxes`: an array of `TaxGroup`.
  - `linesNet`, `settlement`, `net`, `tax`, `gross`, `rounding`, `payable`: the same meanings as on `Invoice`.

The amounts are defined so that an invoice plus all its credit notes always equals the invoice recomputed for what remains:

- A line's *remaining* quantity is its invoice quantity minus what the earlier notes credited for that line.
- *The figures for quantities Q* means the invoice recomputed from its own `invoice.lines` (any `MIN` top-up line included, in the same order), with each line's quantity replaced by Q:
  - each line priced as `priceLine` prices it;
  - then steps 5 and 6 of `buildInvoice`, with the same customer, settlement percentage and tax codes;
  - nothing merged, dropped or topped up: no new minimum-charge line, ever.
- Take *before* to be the remaining quantities and *after* to be before minus this note's quantities. Every amount on the note is its figure for *after* minus its figure for *before*. So a note is negative, and crediting everything returns the invoice negated, figure by figure.
- `lines`: one entry per line this note credits, in invoice line order (not request order). `net` is that line's net for *after* minus for *before*.
- `taxes`: one entry per tax group of the invoice, in the invoice's order, each of `net`, `settlement`, `base` and `tax` taken as *after* minus *before*. A group whose four amounts are all 0 is left out.
- The totals, `rounding` and `payable` included, follow the same after-minus-before rule.

`creditNote` refuses a request with the first of these, in this order:

1. `{ kind: 'wrong-invoice', number }`: some earlier note's `invoiceNumber` is not this invoice's number. `number` is the first such note's own number.
2. `{ kind: 'empty' }`: the request has no lines.
3. The request's lines, one at a time in request order, each checked completely before the next. For each line, these checks run in this order:
   - `{ kind: 'unknown-line', line }`: `line` is not an integer from 1 to the number of invoice lines.
   - `{ kind: 'duplicate-line', line }`: the line already appeared in this request.
   - `{ kind: 'bad-quantity', line }`: the quantity is not a decimal above zero with at most three decimals.
   - `{ kind: 'not-creditable', line }`: the invoice line's quantity is negative (goods taken back).
   - `{ kind: 'over-credit', line }`: the quantity is more than what remains of the line.

A tax code missing from `table` is `{ kind: 'unknown-tax-code', code }`, as in `buildInvoice`.

Keep every existing export working as it does now. The hidden tests check the existing behaviour, quirks included, as well as the two tickets. The existing tests are in `src/invoice.test.ts`; run them with `bun test`.
