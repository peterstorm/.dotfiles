// Exchange rates: the quotes finance enters, and the rate in force on a given day.
import { isIsoDate, type IsoDate } from './dates.ts';
import { BASE_CURRENCY, type Currency, isCurrency, ONE, parseRate, type Rate } from './money.ts';
import { err, ok, type Result } from './result.ts';

// A quote as entered: one unit of CURRENCY is worth RATE base-currency units from DATE on.
export type Quote = Readonly<{ currency: string; date: string; rate: string }>;

export type DatedRate = Readonly<{ date: IsoDate; rate: Rate }>;

// Per currency, its quotes in ascending date order, at most one per date.
export type RateTable = ReadonlyMap<Currency, readonly DatedRate[]>;

export type FxError =
  | { kind: 'bad-quote'; quote: Quote; reason: string }
  | { kind: 'no-rate'; currency: Currency; date: IsoDate };

// buildRateTable: QUOTES (in any order) to a table, or the first bad quote: an unknown or
// base currency, a date that is not a calendar day, a rate parseRate refuses, or a second
// quote for the same currency and date.
export const buildRateTable = (quotes: readonly Quote[]): Result<RateTable, FxError> => {
  const table = new Map<Currency, DatedRate[]>();
  for (const quote of quotes) {
    if (!isCurrency(quote.currency)) return err({ kind: 'bad-quote', quote, reason: 'unknown currency' });
    if (quote.currency === BASE_CURRENCY) return err({ kind: 'bad-quote', quote, reason: 'the base currency has no rate' });
    if (!isIsoDate(quote.date)) return err({ kind: 'bad-quote', quote, reason: 'bad date' });
    const rate = parseRate(quote.rate);
    if (!rate.ok) return err({ kind: 'bad-quote', quote, reason: 'bad rate' });
    const list = table.get(quote.currency) ?? [];
    if (list.some((r) => r.date === quote.date)) return err({ kind: 'bad-quote', quote, reason: 'duplicate date' });
    list.push({ date: quote.date, rate: rate.value });
    table.set(quote.currency, list);
  }
  for (const list of table.values()) list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return ok(table);
};

// rateOn: the rate in force for CURRENCY on DATE: the quote with the latest date on or
// before DATE. A quote takes effect on its own date. The base currency's rate is always
// one. No quote on or before DATE is a no-rate error.
export const rateOn = (table: RateTable, currency: Currency, date: IsoDate): Result<Rate, FxError> => {
  if (currency === BASE_CURRENCY) return ok(ONE);
  const list = table.get(currency) ?? [];
  // Binary search for the last quote in force: lists run to thousands of daily quotes.
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const quote = list[mid];
    if (quote !== undefined && quote.date <= date) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const hit = list[found];
  return hit === undefined ? err({ kind: 'no-rate', currency, date }) : ok(hit.rate);
};
