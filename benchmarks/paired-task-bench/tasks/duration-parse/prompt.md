Implement `parseDuration` in `src/duration.ts`. Its signature and the `Result` type are already there; only the body is missing.

The input is a duration written as one or more `<number><unit>` parts with no spaces, for example `1h30m`, `45s`, `2d`, `1.5h`, `250ms`, `1d2h3m4s5ms`.

- Units, from largest to smallest: `d` (days), `h` (hours), `m` (minutes), `s` (seconds), `ms` (milliseconds).
- A number is digits with an optional fractional part (`1.5`, `0.25`); no sign, no exponent, and a `.` must have digits on both sides (`.5` and `1.` are errors).
- Parts must appear from the largest unit to the smallest, each unit at most once (`30m1h` and `1h1h` are errors).
- The result is the total in milliseconds, rounded to the nearest whole millisecond.
- Return `{ ok: false, error }` (never throw) for anything else: an empty or blank string, whitespace anywhere, an unknown unit, a part with no number or no unit, a sign, units out of order or repeated. `error` is a short human-readable message.

Add tests for what you build in `src/duration.test.ts` and run them with `bun test`.
