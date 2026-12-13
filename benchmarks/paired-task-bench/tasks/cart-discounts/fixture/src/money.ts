// Money in currency units, e.g. 19.99.
export type Money = number;

export const add = (a: Money, b: Money): Money => a + b;
export const times = (a: Money, n: number): Money => a * n;
export const percentOf = (a: Money, percent: number): Money => (a * percent) / 100;
export const formatMoney = (a: Money): string => `${a < 0 ? '-' : ''}${Math.abs(a)}`;
