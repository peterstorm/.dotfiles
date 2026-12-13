export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const UNITS: ReadonlyArray<readonly [string, number]> = [
  ['d', 86_400_000],
  ['h', 3_600_000],
  ['m', 60_000],
  ['s', 1_000],
  ['ms', 1],
];

// parseDuration: a duration such as "1h30m" in whole milliseconds.
export function parseDuration(input: string): Result<number> {
  if (input === '') return { ok: false, error: 'empty duration' };
  const part = /(\d+(?:\.\d+)?)(ms|d|h|m|s)/y;
  let total = 0;
  let lastRank = -1;
  let at = 0;
  while (at < input.length) {
    part.lastIndex = at;
    const match = part.exec(input);
    if (match === null) return { ok: false, error: `cannot read a part at position ${at}` };
    const [, digits, unit] = match;
    const rank = UNITS.findIndex(([u]) => u === unit);
    if (rank <= lastRank) return { ok: false, error: `unit ${unit} is out of order or repeated` };
    lastRank = rank;
    total += Number(digits) * (UNITS[rank]?.[1] ?? 0);
    at = part.lastIndex;
  }
  return { ok: true, value: Math.round(total) };
}
