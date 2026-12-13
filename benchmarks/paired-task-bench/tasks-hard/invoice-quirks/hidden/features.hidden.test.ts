import { describe, test } from 'bun:test';
import { type CreditNote, creditNote, type CreditRequest } from '../src/credit-note.ts';
import { buildInvoice, type Customer, type Invoice } from '../src/invoice.ts';
import type { LineInput } from '../src/lines.ts';
import { renderInvoice } from '../src/render.ts';
import { parseTaxTable, type TaxRow } from '../src/tax.ts';
import { expect, invoicing, line, plain, tableOf, totals } from './helpers.ts';

const table = tableOf([
  { code: 'STD', rate: '21' },
  { code: 'RED', rate: '9' },
  { code: 'ZERO', rate: '0' },
  { code: 'ODD', rate: '6.5' },
  { code: 'LUX', tiers: [{ upTo: '1000.00', rate: '10' }, { upTo: '5000.00', rate: '20' }, { rate: '30' }] },
  { code: 'TWO', tiers: [{ upTo: '0.06', rate: '10' }, { rate: '20' }] },
]);
const { invoice } = invoicing(table);

// ---------------------------------------------------------------- tiered tax

describe('tiered tax codes', () => {
  const lux = (price: string, customer: Customer = plain) => invoice([line('L', '1', price, { taxCode: 'LUX' })], customer);

  test.each([
    ['500.00', 5000],
    ['1000.00', 10000],
    ['1000.01', 10000],
    ['1500.00', 20000],
    ['5000.00', 90000],
    ['6000.00', 120000],
    ['0.25', 2],
    ['0.35', 4],
  ])('tax on %s is %p cents', (price, tax) => {
    expect(lux(price).taxes).toEqual([{ code: 'LUX', net: Number(price.replace('.', '')), settlement: 0, base: Number(price.replace('.', '')), tax }]);
  });

  test('the exact sum is rounded once, not each tier', () => {
    // 0.06 at 10% = 0.6 cents, 0.03 at 20% = 0.6 cents: 1.2 -> 1 (each tier rounded would give 2).
    expect(invoice([line('T', '1', '0.09', { taxCode: 'TWO' })]).tax).toBe(1);
  });

  test('a negative base is taxed as minus the tax on its absolute value', () => {
    expect(lux('-1500.00').tax).toBe(-20000);
    expect(lux('-0.25').tax).toBe(-2);
    const inv = invoice([line('L', '1', '700.00', { taxCode: 'LUX' }), line('R', '-1', '1200.00', { taxCode: 'LUX' }), line('S', '1', '600.00')]);
    expect(inv.taxes.find((t) => t.code === 'LUX')).toEqual({ code: 'LUX', net: -50000, settlement: 0, base: -50000, tax: -5000 });
  });

  test('tiers apply to the group base, after the settlement discount', () => {
    const inv = invoice([line('A', '1', '600.00', { taxCode: 'LUX' }), line('B', '1', '600.00', { taxCode: 'LUX' })], { ...plain, settlementPercent: '10' });
    // 1200.00 - 120.00 = 1080.00: 100.00 + 80.00 * 20% = 116.00.
    expect(inv.taxes).toEqual([{ code: 'LUX', net: 120000, settlement: 12000, base: 108000, tax: 11600 }]);
  });

  test('exempt customers pay no tiered tax either', () => {
    expect(lux('6000.00', { ...plain, taxMode: 'exempt' }).tax).toBe(0);
  });

  test('a tiered code can be the default code, for the minimum charge too', () => {
    const inv = invoice([line('A', '1', '100.00')], { ...plain, minimumCharge: '1500.00' }, 'LUX');
    expect(inv.lines.map((l) => [l.sku, l.taxCode, l.net])).toEqual([
      ['A', 'LUX', 10000],
      ['MIN', 'LUX', 140000],
    ]);
    expect(inv.tax).toBe(20000);
  });

  test('flat codes are unchanged', () => {
    expect(invoice([line('A', '3', '33.33'), line('B', '1', '0.30', { taxCode: 'ODD' })]).taxes.map((t) => t.tax)).toEqual([2100, 2]);
  });

  test('the text names a tiered code "tiered"', () => {
    const inv = invoice([line('W', '2', '750.00', { taxCode: 'LUX' }), line('A', '1', '10.00')]);
    expect(renderInvoice(inv, table)).toBe(
      [
        'Invoice INV-2026-00042',
        'Customer: Bakkerij Jansen (C-1)',
        '1. W w: 2 x 750 = 1.500,00',
        '2. A a: 1 x 10 = 10,00',
        'Lines total: 1.510,00',
        'Net: 1.510,00',
        'Tax LUX tiered on 1.500,00: 200,00',
        'Tax STD 21% on 10,00: 2,10',
        'Total: 1.712,10',
        'Payable: 1.712,10',
      ].join('\n'),
    );
  });

  test.each([
    ['both rate and tiers', { code: 'BAD', rate: '10', tiers: [{ rate: '10' }] }],
    ['neither rate nor tiers', { code: 'BAD' }],
    ['no tiers', { code: 'BAD', tiers: [] }],
    ['a bound on the last tier', { code: 'BAD', tiers: [{ upTo: '100.00', rate: '10' }] }],
    ['a middle tier without a bound', { code: 'BAD', tiers: [{ rate: '10' }, { rate: '20' }] }],
    ['bounds that do not increase', { code: 'BAD', tiers: [{ upTo: '100.00', rate: '10' }, { upTo: '100.00', rate: '15' }, { rate: '20' }] }],
    ['a zero bound', { code: 'BAD', tiers: [{ upTo: '0', rate: '10' }, { rate: '20' }] }],
    ['a bound with three decimals', { code: 'BAD', tiers: [{ upTo: '1.005', rate: '10' }, { rate: '20' }] }],
    ['a bad tier rate', { code: 'BAD', tiers: [{ upTo: '100.00', rate: '101' }, { rate: '20' }] }],
  ])('refuses %s', (_, row) => {
    const r = parseTaxTable([{ code: 'STD', rate: '21' }, row as TaxRow]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ kind: 'bad-tax-code', code: 'BAD' });
  });
});

// ---------------------------------------------------------------- credit notes

const vanDijk: Customer = { id: 'C-7', name: 'Van Dijk BV', taxMode: 'standard', settlementPercent: '2', cashRounding: true };
const bigLines: LineInput[] = [
  line('A', '10', '12.3456', { discountPercent: '7.5' }),
  line('B', '3', '19.99', { taxCode: 'RED' }),
  line('C', '2', '799.00', { taxCode: 'LUX' }),
  line('D', '1', '-5.00'),
  line('E', '2.5', '80.00', { discountPercent: '10' }),
];
const big = invoice(bigLines, vanDijk);

const credit = (inv: Invoice, request: CreditRequest, earlier: CreditNote[] = []) => creditNote(inv, table, request, earlier);
const mustCredit = (inv: Invoice, request: CreditRequest, earlier: CreditNote[] = []): CreditNote => {
  const r = credit(inv, request, earlier);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

describe('credit notes', () => {
  test('the invoice they start from', () => {
    expect(big.taxes).toEqual([
      { code: 'STD', net: 28921, settlement: 578, base: 28343, tax: 5952 },
      { code: 'RED', net: 5997, settlement: 120, base: 5877, tax: 529 },
      { code: 'LUX', net: 159800, settlement: 3196, base: 156604, tax: 21321 },
    ]);
    expect(totals(big)).toEqual([194718, 3894, 190824, 27802, 218626, -1, 218625]);
  });

  test('crediting one of two watches takes the tax off the top tier', () => {
    const note = mustCredit(big, { number: 'CN-1', lines: [{ line: 3, quantity: '1' }] });
    expect(note.number).toBe('CN-1');
    expect(note.invoiceNumber).toBe('INV-2026-00042');
    expect(note.lines).toEqual([{ line: 3, sku: 'C', quantity: 1000, net: -79900 }]);
    // Remaining LUX group: 799.00 - 15.98 = 783.02, taxed 78.30; before it was 213.21.
    expect(note.taxes).toEqual([{ code: 'LUX', net: -79900, settlement: -1598, base: -78302, tax: -13491 }]);
    // Remaining gross 1268.33 is paid as 1268.35, against 2186.25 before.
    expect(totals(note)).toEqual([-79900, -1598, -78302, -13491, -91793, 3, -91790]);
  });

  test('the second watch, after the first', () => {
    const first = mustCredit(big, { number: 'CN-1', lines: [{ line: 3, quantity: '1' }] });
    const second = mustCredit(big, { number: 'CN-2', lines: [{ line: 3, quantity: '1' }] }, [first]);
    expect(second.taxes).toEqual([{ code: 'LUX', net: -79900, settlement: -1598, base: -78302, tax: -7830 }]);
    expect(credit(big, { number: 'CN-3', lines: [{ line: 3, quantity: '0.001' }] }, [first, second])).toEqual({
      ok: false,
      error: { kind: 'over-credit', line: 3 },
    });
  });

  test('a full credit is exactly the invoice negated', () => {
    const note = mustCredit(big, { number: 'CN-9', lines: [5, 4, 3, 2, 1].map((l) => ({ line: l, quantity: String((big.lines[l - 1]?.quantity ?? 0) / 1000) })) });
    expect(note.lines).toEqual(big.lines.map((l, i) => ({ line: i + 1, sku: l.sku, quantity: l.quantity, net: -l.net })));
    expect(note.taxes).toEqual(big.taxes.map((t) => ({ code: t.code, net: -t.net, settlement: -t.settlement, base: -t.base, tax: -t.tax })));
    expect(totals(note)).toEqual(totals(big).map((x) => -x));
  });

  test('notes in several parts add up to the full credit', () => {
    const n1 = mustCredit(big, { number: 'P1', lines: [{ line: 3, quantity: '1' }, { line: 1, quantity: '3.5' }] });
    const n2 = mustCredit(big, { number: 'P2', lines: [{ line: 5, quantity: '2.5' }, { line: 1, quantity: '6.499' }, { line: 2, quantity: '1' }] }, [n1]);
    const n3 = mustCredit(
      big,
      { number: 'P3', lines: [{ line: 2, quantity: '2' }, { line: 3, quantity: '1' }, { line: 4, quantity: '1' }, { line: 1, quantity: '0.001' }] },
      [n1, n2],
    );
    expect(n1.lines.map((l) => [l.line, l.quantity])).toEqual([
      [1, 3500],
      [3, 1000],
    ]);
    const notes = [n1, n2, n3];
    const sum = (f: (n: CreditNote) => number) => notes.reduce((s, n) => s + f(n), 0);
    expect([sum((n) => n.linesNet), sum((n) => n.settlement), sum((n) => n.net), sum((n) => n.tax), sum((n) => n.gross), sum((n) => n.rounding), sum((n) => n.payable)]).toEqual(
      totals(big).map((x) => -x),
    );
    for (const group of big.taxes) {
      const credited = notes.flatMap((n) => n.taxes.filter((t) => t.code === group.code));
      expect(credited.reduce((s, t) => s + t.tax, 0)).toBe(-group.tax);
      expect(credited.reduce((s, t) => s + t.base, 0)).toBe(-group.base);
    }
    big.lines.forEach((l, i) => {
      expect(notes.flatMap((n) => n.lines.filter((x) => x.line === i + 1)).reduce((s, x) => s + x.net, 0)).toBe(-l.net);
    });
    for (const n of notes) expect(n.net).toBe(n.linesNet - n.settlement);
  });

  test('invoice plus note equals the invoice built for the remaining quantities', () => {
    const note = mustCredit(big, { number: 'CN-1', lines: [{ line: 1, quantity: '3.5' }, { line: 3, quantity: '1' }, { line: 5, quantity: '0.75' }] });
    const remaining = invoice(
      bigLines.map((l, i) => (i === 0 ? { ...l, quantity: '6.5' } : i === 2 ? { ...l, quantity: '1' } : i === 4 ? { ...l, quantity: '1.75' } : l)),
      vanDijk,
    );
    expect(totals(remaining)).toEqual(totals(big).map((x, i) => x + (totals(note)[i] ?? 0)));
    for (const group of remaining.taxes) {
      const before = big.taxes.find((t) => t.code === group.code);
      const delta = note.taxes.find((t) => t.code === group.code) ?? { net: 0, settlement: 0, base: 0, tax: 0 };
      expect([group.net, group.settlement, group.base, group.tax]).toEqual([
        (before?.net ?? 0) + delta.net,
        (before?.settlement ?? 0) + delta.settlement,
        (before?.base ?? 0) + delta.base,
        (before?.tax ?? 0) + delta.tax,
      ]);
    }
    expect(note.lines.map((l) => [l.line, l.quantity, l.net])).toEqual([
      // 6.5 x 12.3456 = 80.2464 -> 80.25, discount 6.01875 -> 6.01, net 74.24; was 114.21.
      [1, 3500, -3997],
      [3, 1000, -79900],
      [5, 750, -5400],
    ]);
  });

  test('a group the note does not touch is left out', () => {
    const note = mustCredit(big, { number: 'CN-1', lines: [{ line: 2, quantity: '1' }] });
    expect(note.taxes.map((t) => t.code)).toEqual(['RED']);
    // 59.97 -> 39.98 remaining: settlement 1.20 -> 0.80, base 58.77 -> 39.18, tax 5.29 -> 3.53.
    expect(note.taxes[0]).toEqual({ code: 'RED', net: -1999, settlement: -40, base: -1959, tax: -176 });
  });

  test('the minimum charge is not topped up again on a credit', () => {
    const inv = invoice([line('PEN', '1', '30.00')], { ...plain, minimumCharge: '50.00' });
    const first = mustCredit(inv, { number: 'CN-1', lines: [{ line: 1, quantity: '1' }] });
    expect(totals(first)).toEqual([-3000, 0, -3000, -630, -3630, 0, -3630]);
    const second = mustCredit(inv, { number: 'CN-2', lines: [{ line: 2, quantity: '1' }] }, [first]);
    expect(second.lines).toEqual([{ line: 2, sku: 'MIN', quantity: 1000, net: -2000 }]);
    expect(totals(second)).toEqual([-2000, 0, -2000, -420, -2420, 0, -2420]);
  });

  test('partial quantities price the line as the invoice would: rounding and truncation on what remains', () => {
    // Line 1: 10 x 12.3456 -7.5% = 114.21. 3.333 remain after crediting 6.667: 3.333 x 12.3456 = 41.1479 -> 41.15,
    // discount 3.08625 -> 3.08, net 38.07; the note's line is 38.07 - 114.21.
    const note = mustCredit(big, { number: 'CN-1', lines: [{ line: 1, quantity: '6.667' }] });
    expect(note.lines).toEqual([{ line: 1, sku: 'A', quantity: 6667, net: -7614 }]);
  });

  test('exempt customers: groups are credited with no tax', () => {
    const inv = invoice([line('A', '2', '100.00'), line('B', '1', '10.00', { taxCode: 'RED' })], { ...plain, taxMode: 'exempt' });
    const note = mustCredit(inv, { number: 'CN-1', lines: [{ line: 1, quantity: '1' }] });
    expect(note.taxes).toEqual([{ code: 'STD', net: -10000, settlement: 0, base: -10000, tax: 0 }]);
    expect(note.payable).toBe(-10000);
  });

  describe('refusals', () => {
    const withReturn = invoice([line('A', '2', '10.00'), line('B', '-1', '5.00')]);
    const ask = (lines: CreditRequest['lines'], inv: Invoice = big, earlier: CreditNote[] = []) => credit(inv, { number: 'CN-X', lines }, earlier);

    test('an earlier note for another invoice', () => {
      const built = buildInvoice({ series: 'INV', year: 2026, sequence: 43, customer: plain, lines: [line('A', '2', '10.00')] }, { table, defaultTaxCode: 'STD' });
      if (!built.ok) throw new Error('setup');
      const mine = mustCredit(big, { number: 'CN-M', lines: [{ line: 1, quantity: '1' }] });
      const other = mustCredit(built.value, { number: 'CN-O', lines: [{ line: 1, quantity: '1' }] });
      expect(other.invoiceNumber).toBe('INV-2026-00043');
      expect(ask([{ line: 1, quantity: '1' }], big, [mine, other])).toEqual({ ok: false, error: { kind: 'wrong-invoice', number: 'CN-O' } });
    });
    test('no lines', () => {
      expect(ask([])).toEqual({ ok: false, error: { kind: 'empty' } });
    });
    test('a line the invoice does not have', () => {
      for (const l of [0, 6, 1.5, -1]) expect(ask([{ line: l, quantity: '1' }])).toEqual({ ok: false, error: { kind: 'unknown-line', line: l } });
    });
    test('a line twice', () => {
      expect(ask([{ line: 1, quantity: '1' }, { line: 1, quantity: '1' }])).toEqual({ ok: false, error: { kind: 'duplicate-line', line: 1 } });
    });
    test('a quantity that is not a positive decimal with at most three decimals', () => {
      for (const q of ['0', '-1', 'abc', '0.0001', '']) expect(ask([{ line: 1, quantity: q }])).toEqual({ ok: false, error: { kind: 'bad-quantity', line: 1 } });
    });
    test('a line with a negative quantity', () => {
      expect(ask([{ line: 2, quantity: '1' }], withReturn)).toEqual({ ok: false, error: { kind: 'not-creditable', line: 2 } });
    });
    test('more than remains', () => {
      expect(ask([{ line: 1, quantity: '10.001' }])).toEqual({ ok: false, error: { kind: 'over-credit', line: 1 } });
      const first = mustCredit(big, { number: 'CN-1', lines: [{ line: 5, quantity: '2' }] });
      expect(ask([{ line: 5, quantity: '0.501' }], big, [first])).toEqual({ ok: false, error: { kind: 'over-credit', line: 5 } });
      expect(credit(big, { number: 'CN-2', lines: [{ line: 5, quantity: '0.5' }] }, [first]).ok).toBe(true);
    });
    test('request lines are checked in order, each completely', () => {
      expect(ask([{ line: 1, quantity: '11' }, { line: 9, quantity: '1' }])).toEqual({ ok: false, error: { kind: 'over-credit', line: 1 } });
      expect(ask([{ line: 9, quantity: '1' }, { line: 1, quantity: '11' }])).toEqual({ ok: false, error: { kind: 'unknown-line', line: 9 } });
      expect(ask([{ line: 2, quantity: 'x' }, { line: 2, quantity: '1' }], withReturn)).toEqual({ ok: false, error: { kind: 'bad-quantity', line: 2 } });
    });
  });
});
