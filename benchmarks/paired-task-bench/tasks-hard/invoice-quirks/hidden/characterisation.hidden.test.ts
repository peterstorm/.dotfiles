import { describe, test } from 'bun:test';
import { buildInvoice } from '../src/invoice.ts';
import { renderInvoice } from '../src/render.ts';
import { expect, invoicing, line, plain, tableOf, totals } from './helpers.ts';

const table = tableOf([
  { code: 'STD', rate: '21' },
  { code: 'RED', rate: '9' },
  { code: 'ZERO', rate: '0' },
  { code: 'ODD', rate: '6.5' },
]);
const { build, invoice } = invoicing(table);

// ---------------------------------------------------------------- existing behaviour, unchanged

describe('characterisation: what the calculator already does', () => {
  test('QUIRK(INV-7): line gross rounds half toward +infinity', () => {
    const inv = invoice([line('UP', '1', '0.025'), line('DOWN', '-1', '0.025', { taxCode: 'RED' }), line('BASE', '1', '10.00')]);
    expect(inv.lines.map((l) => l.gross)).toEqual([3, -2, 1000]);
  });

  test('QUIRK(INV-9): discounts truncate toward zero, also on negative lines', () => {
    const inv = invoice([line('A', '1', '9.99', { discountPercent: '15' }), line('B', '-1', '9.99', { discountPercent: '15' }), line('C', '1', '50.00')]);
    expect(inv.lines.map((l) => [l.gross, l.discount, l.net])).toEqual([
      [999, 149, 850],
      [-999, -149, -850],
      [5000, 0, 5000],
    ]);
  });

  test('QUIRK(INV-3, INV-4): merging needs the same sku, price, discount and tax code; zero lines vanish', () => {
    const inv = invoice([
      line('X', '1', '2.00', { description: 'first' }),
      line('Y', '2', '1.00'),
      line('X', '2', '2.00', { description: 'second' }),
      line('X', '1', '2.10'),
      line('X', '1', '2.00', { discountPercent: '5' }),
      line('X', '1', '2.00', { taxCode: 'RED' }),
      line('Y', '-2', '1.00'),
    ]);
    expect(inv.lines.map((l) => [l.sku, l.description, l.quantity, l.unitPrice])).toEqual([
      ['X', 'first', 3000, 20000],
      ['X', 'x', 1000, 21000],
      ['X', 'x', 1000, 20000],
      ['X', 'x', 1000, 20000],
    ]);
    expect(inv.lines.map((l) => [l.discountPercent, l.taxCode])).toEqual([
      [0, 'STD'],
      [0, 'STD'],
      [500, 'STD'],
      [0, 'RED'],
    ]);
  });

  test('QUIRK(INV-12): tax groups in order of first appearance; settlement and tax once per group', () => {
    const inv = invoice(
      [line('A', '1', '10.25', { taxCode: 'RED' }), line('B', '1', '10.25'), line('C', '1', '0.01', { taxCode: 'RED' })],
      { ...plain, settlementPercent: '2' },
    );
    // RED: 10.26 * 2% = 0.2052 -> 0.21; STD: 10.25 * 2% = 0.205 -> 0.20 (half to even).
    expect(inv.taxes).toEqual([
      { code: 'RED', net: 1026, settlement: 21, base: 1005, tax: 90 },
      { code: 'STD', net: 1025, settlement: 20, base: 1005, tax: 211 },
    ]);
    expect(totals(inv)).toEqual([2051, 41, 2010, 301, 2311, 0, 2311]);
  });

  test('tax rounds half to even once per group, not per line', () => {
    // 0.50 at 9% is 4.5 cents: half to even gives 4. Five such lines: 2.50 at 9% = 22.5 -> 22.
    const inv = invoice([1, 2, 3, 4, 5].map((i) => line(`S${i}`, '1', '0.50', { taxCode: 'RED' })));
    expect(inv.taxes).toEqual([{ code: 'RED', net: 250, settlement: 0, base: 250, tax: 22 }]);
    expect(invoice([line('S', '1', '0.50', { taxCode: 'RED' })]).tax).toBe(4);
    expect(invoice([line('S', '1', '0.30', { taxCode: 'ODD' })]).tax).toBe(2); // 1.95 -> 2
  });

  test('QUIRK(INV-15): the minimum charge', () => {
    const who = { ...plain, minimumCharge: '50.00', settlementPercent: '10' };
    const inv = invoice([line('PEN', '1', '30.00', { taxCode: 'RED' })], who);
    expect(inv.lines.map((l) => [l.sku, l.description, l.quantity, l.unitPrice, l.taxCode, l.net])).toEqual([
      ['PEN', 'pen', 1000, 300000, 'RED', 3000],
      ['MIN', 'Minimum charge top-up', 1000, 200000, 'STD', 2000],
    ]);
    expect(inv.taxes).toEqual([
      { code: 'RED', net: 3000, settlement: 300, base: 2700, tax: 243 },
      { code: 'STD', net: 2000, settlement: 200, base: 1800, tax: 378 },
    ]);
    expect(invoice([line('PEN', '1', '50.00')], who).lines.length).toBe(1);
    expect(invoice([line('PEN', '-1', '30.00')], who).lines.length).toBe(1);
  });

  test('QUIRK(INV-21): cash rounding to 5 cents', () => {
    const cash = { ...plain, cashRounding: true };
    const of = (price: string) => {
      const inv = invoice([line('Z', '1', price, { taxCode: 'ZERO' })], cash);
      return [inv.gross, inv.rounding, inv.payable];
    };
    expect(of('12.32')).toEqual([1232, -2, 1230]);
    expect(of('12.33')).toEqual([1233, 2, 1235]);
    expect(of('12.35')).toEqual([1235, 0, 1235]);
    expect(of('-12.32')).toEqual([-1232, 2, -1230]);
    expect(of('-12.33')).toEqual([-1233, -2, -1235]);
  });

  test('exempt and reverse-charge customers pay no tax but keep their groups', () => {
    for (const taxMode of ['exempt', 'reverse-charge'] as const) {
      const inv = invoice([line('A', '1', '100.00'), line('B', '1', '10.00', { taxCode: 'RED' })], { ...plain, taxMode });
      expect(inv.taxes.map((t) => [t.code, t.base, t.tax])).toEqual([
        ['STD', 10000, 0],
        ['RED', 1000, 0],
      ]);
      expect(inv.payable).toBe(11000);
    }
  });

  test('errors', () => {
    expect(buildInvoice({ series: 'inv', year: 2026, sequence: 1, customer: plain, lines: [] }, { table, defaultTaxCode: 'STD' })).toEqual({
      ok: false,
      error: { kind: 'bad-number' },
    });
    expect(build([line('A', '1', '1.00')], { ...plain, settlementPercent: '101' })).toEqual({ ok: false, error: { kind: 'bad-customer', field: 'settlementPercent' } });
    expect(build([line('A', '1', '1.00')], plain, 'NOPE')).toEqual({ ok: false, error: { kind: 'unknown-tax-code', code: 'NOPE' } });
    expect(build([line('A', '1', '1.00'), line('B', '1.0001', '1.00', { taxCode: 'NOPE' })])).toEqual({
      ok: false,
      error: { kind: 'bad-line', index: 1, field: 'quantity' },
    });
    expect(build([line('A', '1', '1.00'), line('A', '-1', '1.00')])).toEqual({ ok: false, error: { kind: 'empty' } });
  });

  test('the text of a reverse-charge invoice with a minimum charge', () => {
    const inv = invoice([line('PEN', '1.5', '10.0050', { discountPercent: '12.5' })], { ...plain, taxMode: 'reverse-charge', minimumCharge: '1000.00' });
    expect(renderInvoice(inv, table)).toBe(
      [
        'Invoice INV-2026-00042',
        'Customer: Bakkerij Jansen (C-1)',
        '1. PEN pen: 1,5 x 10,005 -12,5% = 13,14',
        '2. MIN Minimum charge top-up: 1 x 986,86 = 986,86',
        'Lines total: 1.000,00',
        'Net: 1.000,00',
        'Tax STD 21% on 1.000,00: 0,00',
        'Total: 1.000,00',
        'Payable: 1.000,00',
        'Reverse charge: VAT to be accounted for by the recipient.',
      ].join('\n'),
    );
  });
});
