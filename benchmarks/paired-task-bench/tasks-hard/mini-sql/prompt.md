Finish the SQL engine: `query(db, sql)` in `src/engine.ts` runs one SELECT statement against an in-memory database and returns `{ columns, rows }` (types in `src/types.ts`). The lexer, the parser and the syntax tree (`src/lexer.ts`, `src/parser.ts`, whose header comment is the grammar, and `src/ast.ts`) are done and correct; do not change them, and use `formatExpr`, `exprEquals` and `childrenOf` from `src/ast.ts` where this spec names them. `src/engine.ts` holds a first attempt that handles simple queries but gets several of the rules below wrong and has no grouping at all; fix it or rewrite it. Every failure is thrown as a `SqlError` (`src/errors.ts`) with the `kind` named below (the parser already throws `parse-error`). No external packages.

## Order of work

1. **FROM**: the table is `db[name]` for an own property `name` (case-sensitive); otherwise `unknown-table`.
2. **Static checks**, before any row is read (so they fire on an empty table too), in this order: `unknown-column`, `invalid-aggregate`, `invalid-order-by`, `ungrouped-column`. Each is described below.
3. **WHERE** keeps a row only when its condition is TRUE (FALSE and NULL drop it).
4. **Grouping**, if the query is grouped, then **HAVING** keeps a group only when its condition is TRUE.
5. **SELECT**: every output expression is evaluated for every remaining row (or group), in order, before ORDER BY, OFFSET and LIMIT. An error in a row that LIMIT would later drop is still raised.
6. **ORDER BY**, then **OFFSET**, then **LIMIT**.

## Columns and output names

- A column reference is `name` or `q.name` and is case-sensitive. A qualifier must be the table's alias when FROM gives one (`FROM emp AS e` allows `e.name`; `emp.name` is then unknown), otherwise the table's name. An unknown name or a wrong qualifier is `unknown-column`. Every column reference in SELECT, WHERE, GROUP BY, HAVING and ORDER BY is checked, except an ORDER BY key that refers to an output column (see ORDER BY).
- Output columns: `*` expands to all the table's columns in table order, each as a bare column reference; it may appear anywhere in the list, with other items. The name of an output column is its alias for `expr AS alias`; the column's name (without qualifier) for a bare column reference; otherwise `formatExpr(expr)`, e.g. `COUNT(*)`, `salary * 2`, `-bonus`, `'x'`, `NULL`. Names may repeat.
- The result's `columns` are those names; each row in `rows` holds the values in the same order.

## Values and expressions

Values are numbers, strings, booleans and NULL (`null`). Conditions use three-valued logic: TRUE, FALSE and NULL (unknown). Binary operators evaluate the left operand, then the right (AND and OR may stop early, below).

- **Comparisons** `=`, `<>` (also written `!=`), `<`, `<=`, `>`, `>=`: NULL when either side is NULL. Otherwise both sides must have the same type, else `type-error`: numbers compare numerically, strings by JavaScript string order (UTF-16 code units, so `'B' < 'a'`), booleans with FALSE < TRUE.
- **NOT** x: TRUE→FALSE, FALSE→TRUE, NULL→NULL.
- **AND**: FALSE if either side is FALSE; otherwise NULL if either is NULL; otherwise TRUE. **OR**: TRUE if either side is TRUE; otherwise NULL if either is NULL; otherwise FALSE. AND evaluates its left side first and, if it is FALSE, does not evaluate the right side; OR does the same when its left side is TRUE.
- Operands of NOT, AND and OR, conditions of WHERE, HAVING and CASE WHEN must be booleans or NULL, else `type-error` (checked when the value is computed).
- `x IS NULL` / `x IS NOT NULL`: always TRUE or FALSE.
- `x IN (e1, …, en)` means `x = e1 OR x = e2 OR … OR x = en`, with `x` evaluated once and OR's rules and early stop, left to right: TRUE if some element equals `x`; otherwise NULL if `x` is NULL or some element is NULL; otherwise FALSE. `x NOT IN (…)` is `NOT (x IN (…))`, so `2 NOT IN (1, NULL)` is NULL. An element of another type than `x` is a `type-error` as for `=`.
- `x BETWEEN a AND b` means `x >= a AND x <= b`, with `x` evaluated once and AND's rules and early stop (`5 BETWEEN NULL AND 3` is FALSE). `NOT BETWEEN` is NOT of that.
- `s LIKE p`: NULL if either is NULL; both must be strings, else `type-error`. In the pattern `%` matches any sequence of characters (also none), `_` exactly one (UTF-16 code unit), and every other character only itself (case-sensitive; `.` or `+` are not special). The whole string must match. `NOT LIKE` negates (NULL stays NULL).
- **Arithmetic** `+ - * / %` and unary `-`: NULL when any operand is NULL (checked first: `NULL / 0` is NULL). Otherwise operands must be numbers, else `type-error`. `/` is JavaScript division (`7 / 2` is `3.5`), `%` is JavaScript `%` (`-7 % 3` is `-1`). A zero right operand of `/` or `%` is `division-by-zero`.
- `a || b`: concatenation; NULL if either is NULL; both must be strings, else `type-error`.
- `CASE WHEN c1 THEN r1 … [ELSE e] END`: the conditions are tried in order and the first that is TRUE gives its result; NULL counts as not TRUE. No match gives the ELSE value, or NULL without ELSE. Only the conditions tried and the chosen result are evaluated.
- `COALESCE(a, b, …)`: the first non-NULL argument, evaluating left to right only as far as needed; NULL if all are NULL.
- `LOWER(s)`, `UPPER(s)` (JavaScript `toLowerCase`/`toUpperCase`), `LENGTH(s)` (UTF-16 code units) take a string; `ABS(n)` takes a number. NULL gives NULL; another type is `type-error`.

## Grouping and aggregates

- A query is **grouped** when it has GROUP BY, or HAVING, or an aggregate (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`) anywhere in its SELECT list or in an ORDER BY key.
- With GROUP BY, the rows left by WHERE that have the same values for all GROUP BY expressions form one group. Here two NULLs are the same (all rows with a NULL key form one group), and values of different types are different (`1` and `'1'`). Groups are output in the order of their first row. No rows means no groups and no output rows.
- A grouped query without GROUP BY has exactly one group holding all rows left by WHERE, **even when there are none**: `SELECT COUNT(*) FROM t WHERE FALSE` returns one row, `[0]`.
- Aggregates are computed over the rows of the group; the argument is evaluated for each row, in row order:
  - `COUNT(*)`: the number of rows. `COUNT(x)`: rows where `x` is not NULL. `COUNT(DISTINCT x)`: the number of distinct non-NULL values (same type and value).
  - `SUM(x)`: the sum of the non-NULL values (JavaScript `+`, in row order); NULL when there are none. A non-NULL value that is not a number is `type-error`.
  - `AVG(x)`: that sum divided by the number of non-NULL values, as a JavaScript number (`2.5`, `106.66666666666667`); NULL when there are none; same `type-error` as SUM.
  - `MIN(x)` / `MAX(x)`: the least / greatest non-NULL value by the comparison ordering above; NULL when there are none. Non-NULL values of more than one type are `type-error`.
- An aggregate in WHERE or in GROUP BY, or inside another aggregate's argument, is `invalid-aggregate`.
- In a grouped query, the SELECT items, HAVING and the ORDER BY keys that are expressions may use a column only inside an aggregate's argument, or inside a subexpression that matches one of the GROUP BY expressions by `exprEquals`. With `GROUP BY dept`, `UPPER(dept)` and `COUNT(name)` are allowed and `name` is not; with `GROUP BY a + b`, `a + b` and `(a + b) * 2` are allowed and `a` or `b + a` are not. A `*` item counts as bare column references. Any other column reference is `ungrouped-column`. Such expressions are evaluated once per group: aggregates over the group's rows, a subexpression matching a GROUP BY expression with the group's value of it.

## ORDER BY

- A key is one of:
  - an integer number literal `n`: the n-th output column (1-based, after `*` expansion); out of range (`0` included) is `invalid-order-by`;
  - a bare, unqualified identifier equal to an output column's name: that output column (the first one of that name). This wins over a table column of the same name. Only a key that is exactly the identifier counts: in `ORDER BY total + 1`, `total` must be a table column;
  - anything else: an expression, evaluated for each row (any table column, selected or not), or for each group in a grouped query.
- Rows are compared by the first key, ties by the second, and so on. The direction is ASC unless DESC is given. NULLs go where `NULLS FIRST` / `NULLS LAST` says; without it, NULLs come **last for ASC and first for DESC**. DESC reverses the order of the non-NULL values only. Rows equal on every key keep their previous order (table order for rows, first-row order for groups) — the sort is stable, also under DESC. Without ORDER BY, rows stay in that order.
- When a key's non-NULL values, over all the rows being sorted, are not all of one type, the query fails with `type-error`.

## OFFSET and LIMIT

After sorting, skip OFFSET rows (default 0), then keep at most LIMIT rows (default: all). `LIMIT 0` returns no rows.

Write your own tests (e.g. `src/engine.test.ts`) and run them with `bun test`.
