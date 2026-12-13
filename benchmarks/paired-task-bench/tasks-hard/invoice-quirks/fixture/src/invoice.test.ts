import { describe, expect, test } from 'bun:test';
import { buildInvoice, type Customer, type Invoice } from './invoice.ts';
import type { LineInput } from './lines.ts';
import { renderInvoice } from './render.ts';
import { parseTaxTable, type TaxTable } from './tax.ts';

const table = ((): TaxTable => {
  const t = parseTaxTable([
    { code: 'STD', rate: '21' },
    { code: 'RED', rate: '9' },
  ]);
  if (!t.ok) throw new Error(JSON.stringify(t.error));
  return t.value;
})();

const customer: Customer = { id: 'C-1', name: 'Bakkerij Jansen', taxMode: 'standard' };

const invoice = (lines: LineInput[], who: Customer = customer): Invoice => {
  const r = buildInvoice({ series: 'INV', year: 2026, sequence: 7, customer: who, lines }, { table, defaultTaxCode: 'STD' });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

const line = (sku: string, quantity: string, unitPrice: string, extra: Partial<LineInput> = {}): LineInput => ({
  sku,
  description: sku.toLowerCase(),
  quantity,
  unitPrice,
  ...extra,
});

describe('existing behaviour', () => {
  test('a plain invoice', () => {
    const inv = invoice([line('WIDGET', '2', '12.50'), line('BOOK', '3', '7.99', { taxCode: 'RED' })]);
    expect(inv.number).toBe('INV-2026-00007');
    expect(inv.taxes).toEqual([
      { code: 'STD', net: 2500, settlement: 0, base: 2500, tax: 525 },
      { code: 'RED', net: 2397, settlement: 0, base: 2397, tax: 216 },
    ]);
    expect([inv.net, inv.tax, inv.gross, inv.payable]).toEqual([4897, 741, 5638, 5638]);
  });

  test('QUIRK(INV-3): repeated lines merge before rounding', () => {
    const inv = invoice([line('NAIL', '0.333', '1.00'), line('NAIL', '0.333', '1.00'), line('NAIL', '0.333', '1.00')]);
    expect(inv.lines.map((l) => [l.quantity, l.gross])).toEqual([[999, 100]]);
  });

  test('QUIRK(INV-9): line discounts are truncated', () => {
    const inv = invoice([line('LAMP', '1', '9.99', { discountPercent: '15' })]);
    expect(inv.lines[0]).toMatchObject({ gross: 999, discount: 149, net: 850 });
  });

  test('QUIRK(INV-15): the minimum charge tops up the lines', () => {
    const inv = invoice([line('PEN', '1', '10.00')], { ...customer, minimumCharge: '25.00' });
    expect(inv.lines.map((l) => [l.sku, l.net])).toEqual([
      ['PEN', 1000],
      ['MIN', 1500],
    ]);
    expect(inv.linesNet).toBe(2500);
  });

  test('the text of an invoice', () => {
    const inv = invoice([line('WIDGET', '2', '12.50', { discountPercent: '10' }), line('BOOK', '3', '7.99', { taxCode: 'RED' })], {
      ...customer,
      settlementPercent: '2',
      cashRounding: true,
    });
    expect(renderInvoice(inv, table)).toBe(
      [
        'Invoice INV-2026-00007',
        'Customer: Bakkerij Jansen (C-1)',
        '1. WIDGET widget: 2 x 12,5 -10% = 22,50',
        '2. BOOK book: 3 x 7,99 = 23,97',
        'Lines total: 46,47',
        'Settlement discount 2%: (0,93)',
        'Net: 45,54',
        'Tax STD 21% on 22,05: 4,63',
        'Tax RED 9% on 23,49: 2,11',
        'Total: 52,28',
        'Rounding: 0,02',
        'Payable: 52,30',
      ].join('\n'),
    );
  });
});
