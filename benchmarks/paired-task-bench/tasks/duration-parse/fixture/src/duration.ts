export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

// parseDuration: a duration such as "1h30m" in whole milliseconds.
export function parseDuration(input: string): Result<number> {
  throw new Error('not implemented');
}
