// Money in currency units at the API (e.g. 19.99); arithmetic happens in whole cents.
export type Money = number;

export const toCents = (a: Money): number => Math.round(a * 100);
export const fromCents = (c: number): Money => c / 100;
const roundHalfAway = (x: number): number => Math.sign(x) * Math.round(Math.abs(x));

export const add = (a: Money, b: Money): Money => fromCents(toCents(a) + toCents(b));
export const times = (a: Money, n: number): Money => fromCents(toCents(a) * n);
export const percentOf = (a: Money, percent: number): Money => fromCents(roundHalfAway((toCents(a) * percent) / 100));
export const formatMoney = (a: Money): string => {
  const c = toCents(a);
  const abs = Math.abs(c);
  return `${c < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
};
