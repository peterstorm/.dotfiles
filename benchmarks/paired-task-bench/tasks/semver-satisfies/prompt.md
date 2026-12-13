Implement `satisfies(version, range)` in `src/semver.ts`, following npm's range semantics for release versions (no prerelease tags, no build metadata, no external packages). It returns `true` or `false`, and throws a `TypeError` when the version or the range is malformed.

A version is `MAJOR.MINOR.PATCH`, each a non-negative integer without leading zeros (`0` is fine, `01` is not).

A range is one or more comparator sets joined by `||`; the version satisfies the range when it satisfies any set. A comparator set is one or more comparators separated by whitespace; the version must satisfy all of them. Surrounding whitespace is ignored. Comparators:

- `1.2.3` or `=1.2.3`: exactly that version.
- `>1.2.3`, `>=1.2.3`, `<1.2.3`, `<=1.2.3`.
- X-ranges: `*`, `x` and `X` match any version; `1.x` / `1.*` / `1` mean `>=1.0.0 <2.0.0`; `1.2.x` / `1.2` mean `>=1.2.0 <1.3.0`. An empty range string means `*`.
- Tilde: `~1.2.3` is `>=1.2.3 <1.3.0`; `~1.2` is `>=1.2.0 <1.3.0`; `~1` is `>=1.0.0 <2.0.0`.
- Caret: `^1.2.3` is `>=1.2.3 <2.0.0`; `^0.2.3` is `>=0.2.3 <0.3.0`; `^0.0.3` is `>=0.0.3 <0.0.4`; `^1.2` / `^1.2.x` is `>=1.2.0 <2.0.0`; `^0.0` / `^0.0.x` is `>=0.0.0 <0.1.0`; `^0` / `^0.x` is `>=0.0.0 <1.0.0`.
- Hyphen ranges: `1.2.3 - 2.3.4` is `>=1.2.3 <=2.3.4`. A partial first version fills zeros (`1.2 - 2.3.4` is `>=1.2.0 <=2.3.4`); a partial second version is an upper bound that excludes the next minor or major (`1.2.3 - 2.3` is `>=1.2.3 <2.4.0`, `1.2.3 - 2` is `>=1.2.3 <3.0.0`).
- An operator may be separated from its version by spaces (`>= 1.2.3`).
- X-ranges with an operator: `>1` is `>=2.0.0`; `>=1.x` is `>=1.0.0`; `<1.2` is `<1.2.0`; `<=1.2` is `<1.3.0`; `>1.2` is `>=1.3.0`.

Write your own tests in `src/semver.test.ts` and run them with `bun test`.
