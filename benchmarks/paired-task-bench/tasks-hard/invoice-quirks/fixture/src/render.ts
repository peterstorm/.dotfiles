// The invoice as text, the way the print shop and the customer portal receive it.
import type { Invoice } from './invoice.ts';
import { formatCents, formatScaled } from './money.ts';
import { rateLabel, type TaxTable } from './tax.ts';

const NOTES = {
  standard: [],
  exempt: ['Exempt from VAT.'],
  'reverse-charge': ['Reverse charge: VAT to be accounted for by the recipient.'],
} as const;

// renderInvoice: one line per invoice line, then the totals. A discount shows only on a
// line that has one, the settlement line only when the customer has a settlement
// percentage, the rounding line only for a cash-rounding customer.
export const renderInvoice = (invoice: Invoice, table: TaxTable): string => {
  const out = [`Invoice ${invoice.number}`, `Customer: ${invoice.customer.name} (${invoice.customer.id})`];
  invoice.lines.forEach((line, i) => {
    const discount = line.discountPercent === 0 ? '' : ` -${formatScaled(line.discountPercent, 2)}%`;
    out.push(
      `${i + 1}. ${line.sku} ${line.description}: ${formatScaled(line.quantity, 3)} x ${formatScaled(line.unitPrice, 4)}${discount} = ${formatCents(line.net)}`,
    );
  });
  out.push(`Lines total: ${formatCents(invoice.linesNet)}`);
  if (invoice.settlementPercent !== 0) {
    out.push(`Settlement discount ${formatScaled(invoice.settlementPercent, 2)}%: ${formatCents(-invoice.settlement)}`);
  }
  out.push(`Net: ${formatCents(invoice.net)}`);
  for (const group of invoice.taxes) {
    const code = table.get(group.code);
    const label = code === undefined ? group.code : `${group.code} ${rateLabel(code)}`;
    out.push(`Tax ${label} on ${formatCents(group.base)}: ${formatCents(group.tax)}`);
  }
  out.push(`Total: ${formatCents(invoice.gross)}`);
  if (invoice.customer.cashRounding === true) out.push(`Rounding: ${formatCents(invoice.rounding)}`);
  out.push(`Payable: ${formatCents(invoice.payable)}`);
  out.push(...NOTES[invoice.customer.taxMode]);
  return out.join('\n');
};
