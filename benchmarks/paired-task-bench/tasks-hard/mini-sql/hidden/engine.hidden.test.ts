import { describe, expect, test } from 'bun:test';
import { query } from '../src/engine.ts';
import { SqlError } from '../src/errors.ts';
import type { Database, Value } from '../src/types.ts';

const db: Database = {
  emp: {
    columns: ['id', 'name', 'dept', 'salary', 'bonus', 'active'],
    rows: [
      [1, 'Ann', 'eng', 120, 10, true],
      [2, 'Bob', 'eng', 100, null, true],
      [3, 'Cid', 'ops', 90, 5, false],
      [4, 'Dee', null, 80, null, null],
      [5, 'Eve', 'ops', null, 20, true],
      [6, 'Fay', 'sales', 70, 0, false],
      [7, 'Gus', null, 110, 15, true],
      [8, 'Hal', 'eng', 100, 10, null],
    ],
  },
  one: { columns: ['k'], rows: [[1]] },
  empty: { columns: ['x', 'y'], rows: [] },
  pairs: { columns: ['a', 'b'], rows: [[1, 2], [2, 1], [3, 3], [0, 3]] },
  mixed: { columns: ['v'], rows: [[1], ['a'], [null]] },
  mixed2: { columns: ['v'], rows: [[1], ['1'], [1], [null], [true]] },
  words: { columns: ['w'], rows: [['b'], ['B'], ['a'], ['A'], ['ab']] },
};

const rows = (sql: string): Value[][] => query(db, sql).rows;
const column = (sql: string): Value[] => rows(sql).map((r) => r[0] ?? null);
const one = (sql: string): Value[] => {
  const r = rows(sql);
  expect(r.length).toBe(1);
  return r[0] ?? [];
};

const kindOf = (sql: string): string => {
  try {
    query(db, sql);
  } catch (e) {
    expect(e).toBeInstanceOf(SqlError);
    return (e as SqlError).kind;
  }
  return 'no error';
};

describe('WHERE with three-valued logic', () => {
  test('comparison with NULL drops the row', () => {
    expect(column('SELECT name FROM emp WHERE bonus > 5')).toEqual(['Ann', 'Eve', 'Gus', 'Hal']);
    expect(column('SELECT name FROM emp WHERE NOT bonus > 5')).toEqual(['Cid', 'Fay']);
  });
  test('boolean columns', () => {
    expect(column('SELECT name FROM emp WHERE active')).toEqual(['Ann', 'Bob', 'Eve', 'Gus']);
    expect(column('SELECT name FROM emp WHERE NOT active')).toEqual(['Cid', 'Fay']);
  });
  test('AND / OR with NULL', () => {
    expect(column('SELECT name FROM emp WHERE active OR bonus >= 10')).toEqual(['Ann', 'Bob', 'Eve', 'Gus', 'Hal']);
    expect(column('SELECT name FROM emp WHERE active AND salary >= 100')).toEqual(['Ann', 'Bob', 'Gus']);
    expect(column('SELECT name FROM emp WHERE NOT (active AND bonus > 0)')).toEqual(['Cid', 'Fay']);
  });
  test('truth tables', () => {
    expect(one('SELECT NULL AND FALSE, NULL AND TRUE, FALSE AND NULL, NULL OR TRUE, NULL OR FALSE, TRUE OR NULL, NOT NULL, NULL = NULL, NULL <> 1, NULL IS NULL, 1 IS NOT NULL, NULL IS NOT NULL FROM one'))
      .toEqual([false, null, false, true, null, true, null, null, null, true, true, false]);
  });
  test('IN and NOT IN with NULL', () => {
    expect(one('SELECT 1 IN (1, NULL), 2 IN (1, NULL), 2 NOT IN (1, NULL), 2 NOT IN (1, 3), NULL IN (1, 2), NULL NOT IN (1), \'a\' IN (\'b\', \'a\') FROM one'))
      .toEqual([true, null, null, true, null, null, true]);
    expect(column("SELECT name FROM emp WHERE dept NOT IN ('eng', NULL)")).toEqual([]);
    expect(column("SELECT name FROM emp WHERE dept IN ('ops', 'sales')")).toEqual(['Cid', 'Eve', 'Fay']);
    expect(column("SELECT name FROM emp WHERE dept NOT IN ('eng', 'ops')")).toEqual(['Fay']);
  });
  test('BETWEEN', () => {
    expect(one('SELECT 5 BETWEEN 1 AND 10, 5 BETWEEN NULL AND 3, 5 BETWEEN NULL AND 10, 5 NOT BETWEEN 6 AND NULL, NULL BETWEEN 1 AND 2, 5 NOT BETWEEN 1 AND 10 FROM one'))
      .toEqual([true, false, null, true, null, false]);
    expect(column('SELECT name FROM emp WHERE salary BETWEEN 90 AND 110')).toEqual(['Bob', 'Cid', 'Gus', 'Hal']);
  });
  test('LIKE', () => {
    expect(column("SELECT name FROM emp WHERE name LIKE '_a%'")).toEqual(['Fay', 'Hal']);
    expect(column("SELECT name FROM emp WHERE name NOT LIKE '%e%'")).toEqual(['Ann', 'Bob', 'Cid', 'Fay', 'Gus', 'Hal']);
    expect(one("SELECT 'abc' LIKE 'a_c', 'abc' LIKE 'A%', 'a.c' LIKE 'a.c', 'abc' LIKE 'a.c', 'x' LIKE '%', '' LIKE '%', '' LIKE '_', NULL LIKE 'a', 'a' LIKE NULL, 'a' NOT LIKE 'b', 'a+b' LIKE 'a+b', 'aab' LIKE 'a+b', 'abc' LIKE 'b' FROM one"))
      .toEqual([true, false, true, false, true, true, false, null, null, true, true, false, false]);
  });
  test('short-circuit of AND / OR', () => {
    expect(one('SELECT FALSE AND 1 / 0 = 1, TRUE OR 1 / 0 = 1, FALSE AND 1, TRUE OR 1 FROM one')).toEqual([false, true, false, true]);
    expect(column('SELECT name FROM emp WHERE bonus <> 0 AND 100 / bonus > 6')).toEqual(['Ann', 'Cid', 'Gus', 'Hal']);
    expect(kindOf('SELECT NULL AND 1 / 0 = 1 FROM one')).toBe('division-by-zero');
    expect(kindOf('SELECT NULL OR 1 FROM one')).toBe('type-error');
  });
  test('type errors', () => {
    expect(kindOf("SELECT name FROM emp WHERE salary > 'x'")).toBe('type-error');
    expect(kindOf("SELECT 1 = '1' FROM one")).toBe('type-error');
    expect(kindOf('SELECT name FROM emp WHERE salary')).toBe('type-error');
    expect(kindOf('SELECT NOT 1 FROM one')).toBe('type-error');
    expect(kindOf('SELECT 1 AND TRUE FROM one')).toBe('type-error');
    expect(kindOf("SELECT 1 IN ('1') FROM one")).toBe('type-error');
    expect(kindOf('SELECT TRUE < 1 FROM one')).toBe('type-error');
    expect(one("SELECT 1 = NULL, 'a' < NULL, TRUE > FALSE, 'B' < 'a', 'ab' > 'a' FROM one")).toEqual([null, null, true, true, true]);
  });
});

describe('expressions', () => {
  test('arithmetic', () => {
    expect(one('SELECT 7 / 2, 7 % 3, -7 % 3, 2 * 3 + 1, 2 * (3 + 1), -salary, salary + NULL, 10 - 2 - 3 FROM emp WHERE id = 1'))
      .toEqual([3.5, 1, -1, 7, 8, -120, null, 5]);
    expect(one('SELECT 1 / NULL, NULL / 0, NULL % 0, -NULL FROM one')).toEqual([null, null, null, null]);
    expect(kindOf('SELECT 1 / 0 FROM one')).toBe('division-by-zero');
    expect(kindOf('SELECT 5 % 0 FROM one')).toBe('division-by-zero');
    expect(kindOf('SELECT salary / bonus FROM emp WHERE id = 6')).toBe('division-by-zero');
    expect(kindOf('SELECT 1 + TRUE FROM one')).toBe('type-error');
    expect(kindOf("SELECT -'a' FROM one")).toBe('type-error');
  });
  test('concatenation', () => {
    expect(one("SELECT 'a' || NULL, 'a' || 'b' || 'c', name || '!' FROM emp WHERE id = 2")).toEqual([null, 'abc', 'Bob!']);
    expect(kindOf("SELECT 'a' || 1 FROM one")).toBe('type-error');
  });
  test('CASE', () => {
    expect(rows("SELECT name, CASE WHEN bonus > 10 THEN 'high' WHEN bonus > 0 THEN 'some' ELSE 'none' END AS b FROM emp")).toEqual([
      ['Ann', 'some'], ['Bob', 'none'], ['Cid', 'some'], ['Dee', 'none'], ['Eve', 'high'], ['Fay', 'none'], ['Gus', 'high'], ['Hal', 'some'],
    ]);
    expect(one('SELECT CASE WHEN FALSE THEN 1 END, CASE WHEN NULL THEN 1 ELSE 2 END, CASE WHEN TRUE THEN 1 ELSE 1 / 0 END FROM one')).toEqual([null, 2, 1]);
    expect(kindOf('SELECT CASE WHEN 1 THEN 2 END FROM one')).toBe('type-error');
  });
  test('COALESCE is lazy', () => {
    expect(rows('SELECT name, COALESCE(bonus, salary, -1) FROM emp WHERE id IN (2, 4, 5)')).toEqual([['Bob', 100], ['Dee', 80], ['Eve', 20]]);
    expect(one('SELECT COALESCE(1, 1 / 0), COALESCE(NULL, NULL), COALESCE(NULL, \'z\') FROM one')).toEqual([1, null, 'z']);
  });
  test('scalar functions', () => {
    expect(one('SELECT UPPER(name), LOWER(dept), LENGTH(name), ABS(-3), ABS(NULL), LOWER(NULL), LENGTH(\'\') FROM emp WHERE id = 4'))
      .toEqual(['DEE', null, 3, 3, null, null, 0]);
    expect(kindOf('SELECT LENGTH(salary) FROM emp')).toBe('type-error');
    expect(kindOf('SELECT UPPER(1) FROM one')).toBe('type-error');
    expect(kindOf("SELECT ABS('x') FROM one")).toBe('type-error');
  });
});

describe('output columns', () => {
  test('names: alias, bare column, formatExpr', () => {
    const r = query(db, "SELECT id, name AS who, salary * 2, salary*2+1, (salary + 1) * 2, e.dept, 'x', NULL, TRUE, salary != 1, NOT active, dept IS NOT NULL, -bonus FROM emp AS e WHERE id = 1");
    expect(r.columns).toEqual(['id', 'who', 'salary * 2', 'salary * 2 + 1', '(salary + 1) * 2', 'dept', "'x'", 'NULL', 'TRUE', 'salary <> 1', 'NOT active', 'dept IS NOT NULL', '-bonus']);
    expect(r.rows).toEqual([[1, 'Ann', 240, 241, 242, 'eng', 'x', null, true, true, false, true, -10]]);
  });
  test('star expands in table order, anywhere in the list', () => {
    expect(query(db, 'SELECT * FROM emp WHERE id = 3')).toEqual({
      columns: ['id', 'name', 'dept', 'salary', 'bonus', 'active'],
      rows: [[3, 'Cid', 'ops', 90, 5, false]],
    });
    expect(query(db, 'SELECT k AS n, *, k FROM one')).toEqual({ columns: ['n', 'k', 'k'], rows: [[1, 1, 1]] });
  });
  test('aggregate names', () => {
    expect(query(db, 'SELECT COUNT(*), count(DISTINCT dept), sum(salary) AS total, MAX(bonus) + 1 FROM emp').columns)
      .toEqual(['COUNT(*)', 'COUNT(DISTINCT dept)', 'total', 'MAX(bonus) + 1']);
  });
  test('an empty result still has its columns', () => {
    expect(query(db, 'SELECT x, y AS z, x + 1 FROM empty')).toEqual({ columns: ['x', 'z', 'x + 1'], rows: [] });
  });
});

describe('name resolution', () => {
  test('qualifiers', () => {
    expect(column('SELECT emp.name FROM emp WHERE emp.id = 2')).toEqual(['Bob']);
    expect(column('SELECT e.name FROM emp AS e WHERE e.id = 2')).toEqual(['Bob']);
    expect(kindOf('SELECT emp.name FROM emp AS e')).toBe('unknown-column');
    expect(kindOf('SELECT x.name FROM emp')).toBe('unknown-column');
  });
  test('unknown columns are found before any row is read', () => {
    expect(kindOf('SELECT nope FROM emp')).toBe('unknown-column');
    expect(kindOf('SELECT Name FROM emp')).toBe('unknown-column');
    expect(kindOf('SELECT nope FROM empty')).toBe('unknown-column');
    expect(kindOf('SELECT x FROM empty WHERE nope = 1')).toBe('unknown-column');
    expect(kindOf('SELECT x FROM empty ORDER BY nope')).toBe('unknown-column');
    expect(kindOf('SELECT COUNT(*) FROM empty GROUP BY nope')).toBe('unknown-column');
    expect(kindOf('SELECT COUNT(*) FROM empty HAVING MAX(nope) > 1')).toBe('unknown-column');
  });
  test('tables', () => {
    expect(kindOf('SELECT * FROM nope')).toBe('unknown-table');
    expect(kindOf('SELECT * FROM Emp')).toBe('unknown-table');
    expect(kindOf('SELECT nope FROM nope')).toBe('unknown-table');
    expect(kindOf('SELECT * FROM toString')).toBe('unknown-table');
  });
  test('keywords in any case', () => {
    expect(column('select name from emp where id = 1')).toEqual(['Ann']);
    expect(column('SeLeCt name FrOm emp WhErE dept iS nUlL oRdEr By name DeSc')).toEqual(['Gus', 'Dee']);
  });
  test('parse errors', () => {
    expect(kindOf('SELECT FROM emp')).toBe('parse-error');
    expect(kindOf('SELECT name FROM emp WHERE')).toBe('parse-error');
    expect(kindOf('SELECT foo(name) FROM emp')).toBe('parse-error');
  });
  test('static checks run in the stated order', () => {
    expect(kindOf('SELECT name FROM emp WHERE SUM(nope) > 1')).toBe('unknown-column');
    expect(kindOf('SELECT name FROM empty WHERE COUNT(*) > 1')).toBe('unknown-column');
    expect(kindOf('SELECT x FROM empty WHERE COUNT(*) > 1 ORDER BY 5')).toBe('invalid-aggregate');
    expect(kindOf('SELECT x, COUNT(*) FROM empty ORDER BY 3')).toBe('invalid-order-by');
  });
});

describe('grouping and aggregates', () => {
  test('GROUP BY with every aggregate; groups in first-row order; NULL keys form one group', () => {
    const r = query(db, 'SELECT dept, COUNT(*), COUNT(bonus), SUM(salary), AVG(salary), MIN(name), MAX(bonus) FROM emp GROUP BY dept');
    expect(r.columns).toEqual(['dept', 'COUNT(*)', 'COUNT(bonus)', 'SUM(salary)', 'AVG(salary)', 'MIN(name)', 'MAX(bonus)']);
    expect(r.rows).toEqual([
      ['eng', 3, 2, 320, 320 / 3, 'Ann', 10],
      ['ops', 2, 2, 90, 90, 'Cid', 20],
      [null, 2, 1, 190, 95, 'Dee', 15],
      ['sales', 1, 1, 70, 70, 'Fay', 0],
    ]);
  });
  test('aggregates over only NULLs', () => {
    expect(rows('SELECT dept, SUM(bonus), AVG(bonus), MIN(bonus), MAX(bonus), COUNT(bonus), COUNT(*) FROM emp WHERE id IN (2, 4) GROUP BY dept')).toEqual([
      ['eng', null, null, null, null, 0, 1],
      [null, null, null, null, null, 0, 1],
    ]);
  });
  test('without GROUP BY: one group, even when empty', () => {
    expect(rows('SELECT COUNT(*), COUNT(x), SUM(x), AVG(x), MIN(x), MAX(x) FROM empty')).toEqual([[0, 0, null, null, null, null]]);
    expect(rows('SELECT COUNT(*), \'k\' FROM emp WHERE FALSE')).toEqual([[0, 'k']]);
    expect(rows('SELECT COUNT(*), SUM(salary), AVG(salary), MIN(salary), MAX(name) FROM emp')).toEqual([[8, 670, 670 / 7, 70, 'Hal']]);
    expect(rows('SELECT SUM(name) FROM emp WHERE FALSE')).toEqual([[null]]);
  });
  test('GROUP BY over no rows gives no rows', () => {
    expect(rows('SELECT x, COUNT(*) FROM empty GROUP BY x')).toEqual([]);
    expect(rows('SELECT dept, COUNT(*) FROM emp WHERE id > 100 GROUP BY dept')).toEqual([]);
  });
  test('COUNT(DISTINCT)', () => {
    expect(one('SELECT COUNT(DISTINCT dept), COUNT(dept), COUNT(DISTINCT salary), COUNT(DISTINCT active) FROM emp')).toEqual([3, 6, 6, 2]);
    expect(one('SELECT COUNT(DISTINCT v), COUNT(v), COUNT(*) FROM mixed2')).toEqual([3, 4, 5]);
  });
  test('MIN / MAX on strings and booleans', () => {
    expect(one('SELECT MIN(active), MAX(active), MIN(dept), MAX(dept) FROM emp')).toEqual([false, true, 'eng', 'sales']);
    expect(one('SELECT MIN(w), MAX(w) FROM words')).toEqual(['A', 'b']);
  });
  test('aggregate type errors', () => {
    expect(kindOf('SELECT SUM(name) FROM emp')).toBe('type-error');
    expect(kindOf('SELECT AVG(dept) FROM emp')).toBe('type-error');
    expect(kindOf('SELECT MIN(v) FROM mixed')).toBe('type-error');
    expect(kindOf('SELECT MAX(v) FROM mixed2')).toBe('type-error');
  });
  test('multiple GROUP BY keys', () => {
    expect(rows('SELECT dept, active, COUNT(*) FROM emp GROUP BY dept, active')).toEqual([
      ['eng', true, 2], ['ops', false, 1], [null, null, 1], ['ops', true, 1], ['sales', false, 1], [null, true, 1], ['eng', null, 1],
    ]);
  });
  test('GROUP BY an expression', () => {
    expect(query(db, 'SELECT salary > 95 AS high, COUNT(*) FROM emp GROUP BY salary > 95')).toEqual({
      columns: ['high', 'COUNT(*)'],
      rows: [[true, 4], [false, 3], [null, 1]],
    });
    expect(query(db, 'SELECT a+b, (a + b) * 2, COUNT(*), MIN(a) FROM pairs GROUP BY a + b')).toEqual({
      columns: ['a + b', '(a + b) * 2', 'COUNT(*)', 'MIN(a)'],
      rows: [[3, 6, 3, 0], [6, 12, 1, 3]],
    });
    expect(rows('SELECT UPPER(dept), COUNT(name), 1 FROM emp GROUP BY dept')).toEqual([['ENG', 3, 1], ['OPS', 2, 1], [null, 2, 1], ['SALES', 1, 1]]);
    expect(rows('SELECT e.dept, COUNT(*) FROM emp AS e WHERE dept IS NOT NULL GROUP BY dept')).toEqual([['eng', 3], ['ops', 2], ['sales', 1]]);
  });
  test('HAVING', () => {
    expect(query(db, 'SELECT dept, COUNT(*) AS n FROM emp GROUP BY dept HAVING COUNT(*) > 1')).toEqual({
      columns: ['dept', 'n'],
      rows: [['eng', 3], ['ops', 2], [null, 2]],
    });
    expect(column('SELECT dept FROM emp WHERE id IN (2, 4, 5, 6) GROUP BY dept HAVING SUM(bonus) >= 0')).toEqual(['ops', 'sales']);
    expect(column("SELECT dept FROM emp GROUP BY dept HAVING dept <> 'eng'")).toEqual(['ops', 'sales']);
    expect(rows('SELECT COUNT(*) FROM emp HAVING COUNT(*) > 100')).toEqual([]);
    expect(rows('SELECT COUNT(*) FROM emp HAVING COUNT(*) > 1')).toEqual([[8]]);
    expect(rows('SELECT 1 FROM emp HAVING TRUE')).toEqual([[1]]);
    expect(kindOf('SELECT dept FROM emp GROUP BY dept HAVING COUNT(*)')).toBe('type-error');
  });
  test('ungrouped columns', () => {
    expect(kindOf('SELECT name, COUNT(*) FROM emp GROUP BY dept')).toBe('ungrouped-column');
    expect(kindOf('SELECT dept, COUNT(*) FROM emp')).toBe('ungrouped-column');
    expect(kindOf('SELECT * FROM emp GROUP BY dept')).toBe('ungrouped-column');
    expect(kindOf('SELECT dept FROM emp GROUP BY dept HAVING salary > 1')).toBe('ungrouped-column');
    expect(kindOf('SELECT dept FROM emp GROUP BY dept ORDER BY salary')).toBe('ungrouped-column');
    expect(kindOf('SELECT name FROM emp ORDER BY COUNT(*)')).toBe('ungrouped-column');
    expect(kindOf('SELECT name FROM emp HAVING TRUE')).toBe('ungrouped-column');
    expect(kindOf('SELECT a FROM pairs GROUP BY a + b')).toBe('ungrouped-column');
    expect(kindOf('SELECT b + a FROM pairs GROUP BY a + b')).toBe('ungrouped-column');
    expect(kindOf('SELECT x FROM empty GROUP BY y')).toBe('ungrouped-column');
  });
  test('misplaced aggregates', () => {
    expect(kindOf('SELECT name FROM emp WHERE COUNT(*) > 1')).toBe('invalid-aggregate');
    expect(kindOf('SELECT COUNT(*) FROM emp GROUP BY COUNT(*)')).toBe('invalid-aggregate');
    expect(kindOf('SELECT SUM(COUNT(*)) FROM emp')).toBe('invalid-aggregate');
    expect(kindOf('SELECT MAX(salary + MIN(bonus)) FROM emp')).toBe('invalid-aggregate');
    expect(kindOf('SELECT COUNT(*) FROM empty WHERE MAX(x) > 0')).toBe('invalid-aggregate');
  });
});

describe('ORDER BY', () => {
  test('ASC puts NULLs last, ties keep table order', () => {
    expect(rows('SELECT name, bonus FROM emp ORDER BY bonus')).toEqual([
      ['Fay', 0], ['Cid', 5], ['Ann', 10], ['Hal', 10], ['Gus', 15], ['Eve', 20], ['Bob', null], ['Dee', null],
    ]);
  });
  test('DESC puts NULLs first, ties still keep table order', () => {
    expect(rows('SELECT name, bonus FROM emp ORDER BY bonus DESC')).toEqual([
      ['Bob', null], ['Dee', null], ['Eve', 20], ['Gus', 15], ['Ann', 10], ['Hal', 10], ['Cid', 5], ['Fay', 0],
    ]);
  });
  test('explicit NULLS FIRST / LAST', () => {
    expect(column('SELECT name FROM emp ORDER BY bonus ASC NULLS FIRST')).toEqual(['Bob', 'Dee', 'Fay', 'Cid', 'Ann', 'Hal', 'Gus', 'Eve']);
    expect(column('SELECT name FROM emp ORDER BY bonus DESC NULLS LAST')).toEqual(['Eve', 'Gus', 'Ann', 'Hal', 'Cid', 'Fay', 'Bob', 'Dee']);
  });
  test('several keys with mixed directions', () => {
    expect(column('SELECT name FROM emp ORDER BY dept DESC, salary')).toEqual(['Dee', 'Gus', 'Fay', 'Cid', 'Eve', 'Bob', 'Hal', 'Ann']);
    expect(rows('SELECT name, active FROM emp ORDER BY active, name DESC')).toEqual([
      ['Fay', false], ['Cid', false], ['Gus', true], ['Eve', true], ['Bob', true], ['Ann', true], ['Hal', null], ['Dee', null],
    ]);
  });
  test('by a column that is not selected', () => {
    expect(column('SELECT name FROM emp ORDER BY salary DESC LIMIT 3')).toEqual(['Eve', 'Ann', 'Gus']);
  });
  test('strings sort by code unit', () => {
    expect(column('SELECT w FROM words ORDER BY w')).toEqual(['A', 'B', 'a', 'ab', 'b']);
  });
  test('by alias and by position', () => {
    expect(rows("SELECT name, salary * 2 AS double FROM emp WHERE dept = 'eng' ORDER BY double DESC, 1")).toEqual([['Ann', 240], ['Bob', 200], ['Hal', 200]]);
    expect(column("SELECT name, salary FROM emp WHERE dept = 'eng' ORDER BY 2, 1 DESC")).toEqual(['Hal', 'Bob', 'Ann']);
    expect(column('SELECT *, -id FROM emp WHERE id < 4 ORDER BY 7')).toEqual([3, 2, 1]);
  });
  test('an output name wins over a table column of the same name', () => {
    expect(rows("SELECT name, -salary AS salary FROM emp WHERE dept = 'eng' ORDER BY salary")).toEqual([['Ann', -120], ['Bob', -100], ['Hal', -100]]);
  });
  test('an output name is only recognised as the whole key', () => {
    expect(kindOf('SELECT salary AS s FROM emp ORDER BY s + 1')).toBe('unknown-column');
    expect(column('SELECT name FROM emp WHERE id < 4 ORDER BY -id')).toEqual(['Cid', 'Bob', 'Ann']);
  });
  test('position out of range', () => {
    expect(kindOf('SELECT name FROM emp ORDER BY 2')).toBe('invalid-order-by');
    expect(kindOf('SELECT name FROM emp ORDER BY 0')).toBe('invalid-order-by');
  });
  test('grouped queries', () => {
    expect(rows('SELECT dept, COUNT(*) AS n FROM emp GROUP BY dept ORDER BY n, dept DESC')).toEqual([['sales', 1], [null, 2], ['ops', 2], ['eng', 3]]);
    expect(column('SELECT dept FROM emp GROUP BY dept ORDER BY MAX(salary) DESC')).toEqual(['eng', null, 'ops', 'sales']);
    expect(rows('SELECT COUNT(*) FROM emp ORDER BY MAX(salary)')).toEqual([[8]]);
    expect(rows('SELECT dept, SUM(bonus) AS s FROM emp GROUP BY dept ORDER BY s DESC')).toEqual([['ops', 25], ['eng', 20], [null, 15], ['sales', 0]]);
  });
  test('a constant key keeps the order', () => {
    expect(column("SELECT name FROM emp ORDER BY 'k' DESC")).toEqual(['Ann', 'Bob', 'Cid', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal']);
  });
  test('a key mixing types is a type error', () => {
    expect(kindOf('SELECT v FROM mixed ORDER BY v')).toBe('type-error');
    expect(kindOf('SELECT v FROM mixed2 ORDER BY v DESC')).toBe('type-error');
  });
});

describe('OFFSET and LIMIT', () => {
  test('offset, then limit, after sorting', () => {
    expect(column('SELECT id FROM emp ORDER BY id DESC LIMIT 3 OFFSET 2')).toEqual([6, 5, 4]);
    expect(column('SELECT id FROM emp LIMIT 3 OFFSET 2')).toEqual([3, 4, 5]);
    expect(column('SELECT id FROM emp OFFSET 6')).toEqual([7, 8]);
    expect(column('SELECT id FROM emp LIMIT 2')).toEqual([1, 2]);
    expect(column('SELECT id FROM emp LIMIT 0')).toEqual([]);
    expect(column('SELECT id FROM emp OFFSET 10')).toEqual([]);
    expect(column('SELECT id FROM emp LIMIT 100 OFFSET 7')).toEqual([8]);
  });
  test('every surviving row is evaluated, even past LIMIT', () => {
    expect(kindOf('SELECT 100 / bonus FROM emp WHERE bonus IS NOT NULL LIMIT 1')).toBe('division-by-zero');
    expect(query(db, 'SELECT 100 / bonus FROM emp WHERE bonus > 0 ORDER BY 1')).toEqual({
      columns: ['100 / bonus'],
      rows: [[5], [100 / 15], [10], [10], [20]],
    });
  });
});
