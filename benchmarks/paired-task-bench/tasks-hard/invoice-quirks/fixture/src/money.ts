// Fixed-point numbers for invoicing. Every amount is an integer of some scale:
//   cents          amounts of money (EUR), scale 100
//   price units    unit prices, scale 10,000 (price lists carry four decimals)
//   thousandths    quantities, scale 1,000
//   basis points   discount and settlement percentages, scale 100 (12.5% is 1250)
//   millipercent   tax rates, scale 1,000 (21% is 21000)
// The rounding helpers take an exact fraction N / D (D > 0) and say how it is rounded.

export type Cents = number;

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

// parseScaled: decimal TEXT as an integer at 10^DECIMALS ("1.5" at 3 decimals is 1500),
// or null when TEXT is not a plain decimal or has more than DECIMALS decimals.
export const parseScaled = (text: string, decimals: number): number | null => {
  const m = DECIMAL.exec(text.trim());
  const fraction = m?.[3] ?? '';
  if (m === null || fraction.length > decimals) return null;
  const magnitude = Number(`${m[2]}${fraction.padEnd(decimals, '0')}`);
  if (!Number.isSafeInteger(magnitude)) return null;
  return m[1] === '-' && magnitude !== 0 ? -magnitude : magnitude;
};

const floorDiv = (n: bigint, d: bigint): bigint => {
  const q = n / d;
  return n % d !== 0n && n < 0n ? q - 1n : q;
};

// roundHalfUp: N / D to the nearest integer, an exact half going UP, toward +infinity
// (2.5 is 3, -2.5 is -2). QUIRK(INV-7): not half away from zero; customers reconcile
// negative lines against this.
export const roundHalfUp = (n: bigint, d: bigint): bigint => floorDiv(2n * n + d, 2n * d);

// roundHalfEven: N / D to the nearest integer, an exact half going to the even neighbour.
export const roundHalfEven = (n: bigint, d: bigint): bigint => {
  const lower = floorDiv(n, d);
  const twice = 2n * (n - lower * d);
  if (twice < d) return lower;
  if (twice > d) return lower + 1n;
  return lower % 2n === 0n ? lower : lower + 1n;
};

// truncate: N / D with the fraction dropped, toward zero.
export const truncate = (n: bigint, d: bigint): bigint => n / d;

const groupThousands = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

// formatCents: the house style, Dutch-like: "1.234,56", "0,05"; a negative amount in
// parentheses, "(12,50)".
export const formatCents = (cents: Cents): string => {
  const abs = Math.abs(cents);
  const text = `${groupThousands(String(Math.floor(abs / 100)))},${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `(${text})` : text;
};

// formatScaled: a scaled integer as a decimal with a comma and no trailing zeros:
// 1500 thousandths is "1,5", 2000 is "2", -333 is "-0,333".
export const formatScaled = (value: number, decimals: number): string => {
  const scale = 10 ** decimals;
  const abs = Math.abs(value);
  const whole = Math.floor(abs / scale);
  const fraction = String(abs % scale).padStart(decimals, '0').replace(/0+$/, '');
  return `${value < 0 ? '-' : ''}${whole}${fraction === '' ? '' : `,${fraction}`}`;
};
