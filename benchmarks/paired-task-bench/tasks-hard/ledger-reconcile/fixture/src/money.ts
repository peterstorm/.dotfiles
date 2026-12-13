// Money is held as a whole number of a currency's minor units, and every conversion is
// exact decimal arithmetic on bigints, rounded once at the end. No floats touch an amount.
import { err, ok, type Result } from './result.ts';

export type Currency = 'USD' | 'EUR' | 'GBP' | 'JPY';

// The ledger's reporting currency. Every posted line carries its value in it.
export const BASE_CURRENCY: Currency = 'USD';

const EXPONENT: Readonly<Record<Currency, number>> = { USD: 2, EUR: 2, GBP: 2, JPY: 0 };

export const exponentOf = (currency: Currency): number => EXPONENT[currency];
export const isCurrency = (text: string): text is Currency => Object.hasOwn(EXPONENT, text);

// Minor: a whole number of the currency's minor units: cents for USD, EUR and GBP; yen
// have no minor unit, so 1 JPY is 1.
export type Minor = number;

export type MoneyError =
  | { kind: 'bad-amount'; text: string; currency: Currency }
  | { kind: 'bad-rate'; text: string };

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

// parseAmount: decimal TEXT in CURRENCY to minor units: "1234.5" EUR is 123450, "-0.05" USD
// is -5, "1200" JPY is 1200. At most the currency's number of decimals ("1.5" JPY and
// "0.001" USD are errors); no thousands separators, no plus sign, no exponent.
export const parseAmount = (text: string, currency: Currency): Result<Minor, MoneyError> => {
  const m = DECIMAL.exec(text);
  const exp = EXPONENT[currency];
  const fraction = m?.[3] ?? '';
  if (m === null || fraction.length > exp) return err({ kind: 'bad-amount', text, currency });
  const magnitude = BigInt(`${m[2]}${fraction.padEnd(exp, '0')}`);
  const value = Number(m[1] === '-' ? -magnitude : magnitude);
  if (!Number.isSafeInteger(value)) return err({ kind: 'bad-amount', text, currency });
  return ok(value === 0 ? 0 : value);
};

// formatAmount: minor units back to the decimal text parseAmount reads: 123450 EUR is
// "1234.50", -5 USD is "-0.05", 1200 JPY is "1200".
export const formatAmount = (minor: Minor, currency: Currency): string => {
  const exp = EXPONENT[currency];
  const sign = minor < 0 ? '-' : '';
  const digits = String(Math.abs(minor)).padStart(exp + 1, '0');
  if (exp === 0) return `${sign}${digits}`;
  return `${sign}${digits.slice(0, -exp)}.${digits.slice(-exp)}`;
};

// Rate: what one unit of a currency is worth in the base currency, an exact decimal with
// at most six decimals ("1.0825": one EUR is 1.0825 USD), held in millionths.
export type Rate = Readonly<{ micros: bigint }>;

const RATE_SCALE = 1_000_000n;

// parseRate: a positive decimal with at most six decimals.
export const parseRate = (text: string): Result<Rate, MoneyError> => {
  const m = DECIMAL.exec(text);
  const fraction = m?.[3] ?? '';
  if (m === null || m[1] === '-' || fraction.length > 6) return err({ kind: 'bad-rate', text });
  const micros = BigInt(`${m[2]}${fraction.padEnd(6, '0')}`);
  return micros > 0n ? ok({ micros }) : err({ kind: 'bad-rate', text });
};

export const ONE: Rate = { micros: RATE_SCALE };

// divRoundHalfEven: N / D rounded to the nearest integer, an exact half going to the even
// neighbour (banker's rounding): 5/2 is 2, 7/2 is 4, -5/2 is -2. D must be positive.
export const divRoundHalfEven = (n: bigint, d: bigint): bigint => {
  const q = n / d; // truncates toward zero
  const r = n % d; // same sign as n
  const twice = 2n * (r < 0n ? -r : r);
  if (twice < d) return q;
  const away = n < 0n ? q - 1n : q + 1n;
  if (twice > d) return away;
  return q % 2n === 0n ? q : away;
};

// toBase: AMOUNT minor units of CURRENCY in base-currency minor units at RATE. The exact
// product is rounded once, half to even. A base-currency amount is returned unchanged.
export const toBase = (amount: Minor, currency: Currency, rate: Rate): Minor => {
  if (currency === BASE_CURRENCY) return amount;
  const numerator = BigInt(amount) * rate.micros * 10n ** BigInt(EXPONENT[BASE_CURRENCY]);
  const denominator = RATE_SCALE * 10n ** BigInt(EXPONENT[currency]);
  const value = Number(divRoundHalfEven(numerator, denominator));
  return value === 0 ? 0 : value;
};
