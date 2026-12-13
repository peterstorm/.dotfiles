// SELECT evaluator (reference). See prompt.md for the semantics.
import { childrenOf, type Expr, exprEquals, formatExpr, type OrderItem, type Select } from './ast.ts';
import { SqlError } from './errors.ts';
import { parse } from './parser.ts';
import type { Database, QueryResult, Table, Value } from './types.ts';

type Row = readonly Value[];

// How an ORDER BY key is resolved.
type SortKey =
  | Readonly<{ kind: 'output'; index: number; item: OrderItem }>
  | Readonly<{ kind: 'expr'; expr: Expr; item: OrderItem }>;

// What an expression is evaluated against: one row, and for a grouped query the rows of
// the group (for aggregates).
type Context = Readonly<{ row: Row; group: readonly Row[] | null }>;

const typeOf = (v: Exclude<Value, null>): 'number' | 'string' | 'boolean' =>
  typeof v === 'number' ? 'number' : typeof v === 'string' ? 'string' : 'boolean';

// Ordering of two non-NULL values of the same type: negative, zero or positive.
const compareValues = (a: Exclude<Value, null>, b: Exclude<Value, null>): number => {
  if (typeOf(a) !== typeOf(b)) throw new SqlError('type-error', `cannot compare ${typeOf(a)} with ${typeOf(b)}`);
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

// Equality key: same type and same value.
const valueKey = (v: Value): string => (v === null ? 'null' : `${typeOf(v)}:${String(v)}`);

const expectBoolean = (v: Value, where: string): boolean | null => {
  if (v === null || typeof v === 'boolean') return v;
  throw new SqlError('type-error', `${where} needs a boolean, got ${typeOf(v)}`);
};

const expectNumber = (v: Exclude<Value, null>, where: string): number => {
  if (typeof v === 'number') return v;
  throw new SqlError('type-error', `${where} needs a number, got ${typeOf(v)}`);
};

const expectString = (v: Exclude<Value, null>, where: string): string => {
  if (typeof v === 'string') return v;
  throw new SqlError('type-error', `${where} needs a string, got ${typeOf(v)}`);
};

const likeRegExp = (pattern: string): RegExp => {
  let source = '';
  for (const ch of pattern.split('')) {
    if (ch === '%') source += '[\\s\\S]*';
    else if (ch === '_') source += '[\\s\\S]';
    else source += ch.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
};

const comparison = (op: '=' | '<>' | '<' | '<=' | '>' | '>=', a: Value, b: Value): Value => {
  if (a === null || b === null) return null;
  const c = compareValues(a, b);
  switch (op) {
    case '=':
      return c === 0;
    case '<>':
      return c !== 0;
    case '<':
      return c < 0;
    case '<=':
      return c <= 0;
    case '>':
      return c > 0;
    case '>=':
      return c >= 0;
    default: {
      const unreachable: never = op;
      throw new Error(`unknown comparison ${String(unreachable)}`);
    }
  }
};

const arithmetic = (op: '+' | '-' | '*' | '/' | '%', a: Value, b: Value): Value => {
  if (a === null || b === null) return null;
  const x = expectNumber(a, op);
  const y = expectNumber(b, op);
  switch (op) {
    case '+':
      return x + y;
    case '-':
      return x - y;
    case '*':
      return x * y;
    case '/':
      if (y === 0) throw new SqlError('division-by-zero', 'division by zero');
      return x / y;
    case '%':
      if (y === 0) throw new SqlError('division-by-zero', 'division by zero');
      return x % y;
    default: {
      const unreachable: never = op;
      throw new Error(`unknown operator ${JSON.stringify(unreachable)}`);
    }
  }
};

const not3 = (v: boolean | null): boolean | null => (v === null ? null : !v);

function evaluate(expr: Expr, ctx: Context, columnIndex: (e: Extract<Expr, { kind: 'column' }>) => number): Value {
  const ev = (e: Expr): Value => evaluate(e, ctx, columnIndex);
  switch (expr.kind) {
    case 'literal':
      return expr.value;
    case 'column':
      return ctx.row[columnIndex(expr)] ?? null;
    case 'unary': {
      const v = ev(expr.operand);
      if (expr.op === 'NOT') return not3(expectBoolean(v, 'NOT'));
      return v === null ? null : -expectNumber(v, 'unary -');
    }
    case 'binary': {
      const op = expr.op;
      if (op === 'AND') {
        const l = expectBoolean(ev(expr.left), 'AND');
        if (l === false) return false;
        const r = expectBoolean(ev(expr.right), 'AND');
        if (r === false) return false;
        return l === null || r === null ? null : true;
      }
      if (op === 'OR') {
        const l = expectBoolean(ev(expr.left), 'OR');
        if (l === true) return true;
        const r = expectBoolean(ev(expr.right), 'OR');
        if (r === true) return true;
        return l === null || r === null ? null : false;
      }
      const a = ev(expr.left);
      const b = ev(expr.right);
      if (op === '||') {
        if (a === null || b === null) return null;
        return expectString(a, '||') + expectString(b, '||');
      }
      if (op === '+' || op === '-' || op === '*' || op === '/' || op === '%') return arithmetic(op, a, b);
      return comparison(op, a, b);
    }
    case 'isNull': {
      const isNull = ev(expr.operand) === null;
      return expr.negated ? !isNull : isNull;
    }
    case 'in': {
      const x = ev(expr.operand);
      // x = e1 OR x = e2 OR …, left to right, stopping at the first TRUE.
      let result: boolean | null = false;
      for (const item of expr.list) {
        const eq = comparison('=', x, ev(item));
        if (eq === true) {
          result = true;
          break;
        }
        if (eq === null) result = null;
      }
      return expr.negated ? not3(result) : result;
    }
    case 'between': {
      const x = ev(expr.operand);
      // x >= low AND x <= high, with AND's short-circuit.
      const lowOk = expectBoolean(comparison('>=', x, ev(expr.low)), 'BETWEEN');
      let result: boolean | null;
      if (lowOk === false) {
        result = false;
      } else {
        const highOk = expectBoolean(comparison('<=', x, ev(expr.high)), 'BETWEEN');
        result = highOk === false ? false : lowOk === null || highOk === null ? null : true;
      }
      return expr.negated ? not3(result) : result;
    }
    case 'like': {
      const s = ev(expr.operand);
      const p = ev(expr.pattern);
      if (s === null || p === null) return null;
      const matched = likeRegExp(expectString(p, 'LIKE')).test(expectString(s, 'LIKE'));
      return expr.negated ? !matched : matched;
    }
    case 'case': {
      for (const w of expr.whens) {
        if (expectBoolean(ev(w.when), 'WHEN') === true) return ev(w.then);
      }
      return expr.otherwise === null ? null : ev(expr.otherwise);
    }
    case 'call': {
      const fn = expr.fn;
      if (fn === 'COALESCE') {
        for (const arg of expr.args) {
          const v = ev(arg);
          if (v !== null) return v;
        }
        return null;
      }
      const [arg] = expr.args;
      if (arg === undefined) throw new Error(`${fn} without an argument`);
      const v = ev(arg);
      if (v === null) return null;
      switch (fn) {
        case 'LOWER':
          return expectString(v, 'LOWER').toLowerCase();
        case 'UPPER':
          return expectString(v, 'UPPER').toUpperCase();
        case 'LENGTH':
          return expectString(v, 'LENGTH').length;
        case 'ABS':
          return Math.abs(expectNumber(v, 'ABS'));
        default: {
          const unreachable: never = fn;
          throw new Error(`unknown function ${JSON.stringify(unreachable)}`);
        }
      }
    }
    case 'aggregate': {
      if (ctx.group === null) throw new Error('aggregate outside a grouped query');
      const arg = expr.arg;
      if (arg === '*') return ctx.group.length;
      const values: Exclude<Value, null>[] = [];
      for (const row of ctx.group) {
        const v = evaluate(arg, { row, group: null }, columnIndex);
        if (v !== null) values.push(v);
      }
      switch (expr.fn) {
        case 'COUNT':
          return expr.distinct ? new Set(values.map(valueKey)).size : values.length;
        case 'SUM':
        case 'AVG': {
          if (values.length === 0) return null;
          let sum = 0;
          for (const v of values) sum += expectNumber(v, expr.fn);
          return expr.fn === 'SUM' ? sum : sum / values.length;
        }
        case 'MIN':
        case 'MAX': {
          const [first, ...rest] = values;
          if (first === undefined) return null;
          if (rest.some((v) => typeOf(v) !== typeOf(first))) throw new SqlError('type-error', `${expr.fn} over mixed types`);
          let best = first;
          for (const v of rest) {
            const c = compareValues(v, best);
            if (expr.fn === 'MIN' ? c < 0 : c > 0) best = v;
          }
          return best;
        }
        default: {
          const unreachable: never = expr;
          throw new Error(`unknown aggregate ${JSON.stringify(unreachable)}`);
        }
      }
    }
    default: {
      const unreachable: never = expr;
      throw new Error(`unknown expression ${JSON.stringify(unreachable)}`);
    }
  }
}

// ---- static analysis ----

const walk = (expr: Expr, visit: (e: Expr) => void): void => {
  visit(expr);
  for (const child of childrenOf(expr)) walk(child, visit);
};

const containsAggregate = (expr: Expr): boolean => {
  let found = false;
  walk(expr, (e) => {
    if (e.kind === 'aggregate') found = true;
  });
  return found;
};

// Throws invalid-aggregate for an aggregate nested inside another aggregate's argument.
const checkNestedAggregates = (expr: Expr): void => {
  walk(expr, (e) => {
    if (e.kind === 'aggregate' && e.arg !== '*' && containsAggregate(e.arg)) {
      throw new SqlError('invalid-aggregate', `aggregate inside ${e.fn}`);
    }
  });
};

// Throws ungrouped-column for a column used outside an aggregate and outside every
// subexpression equal to a GROUP BY expression.
const checkGrouped = (expr: Expr, groupBy: readonly Expr[]): void => {
  if (groupBy.some((g) => exprEquals(g, expr))) return;
  if (expr.kind === 'aggregate') return;
  if (expr.kind === 'column') throw new SqlError('ungrouped-column', `${formatExpr(expr)} is neither grouped nor aggregated`);
  for (const child of childrenOf(expr)) checkGrouped(child, groupBy);
};

const outputName = (expr: Expr, alias: string | null): string => {
  if (alias !== null) return alias;
  if (expr.kind === 'column') return expr.name;
  return formatExpr(expr);
};

const findTable = (db: Database, name: string): Table => {
  if (!Object.hasOwn(db, name)) throw new SqlError('unknown-table', `no table ${name}`);
  const table = db[name];
  if (table === undefined) throw new SqlError('unknown-table', `no table ${name}`);
  return table;
};

export function query(db: Database, sql: string): QueryResult {
  const stmt: Select = parse(sql);
  const table = findTable(db, stmt.from.table);
  const visibleQualifier = stmt.from.alias ?? stmt.from.table;

  const columnIndex = (e: Extract<Expr, { kind: 'column' }>): number => {
    if (e.qualifier !== null && e.qualifier !== visibleQualifier) {
      throw new SqlError('unknown-column', `unknown qualifier ${e.qualifier}`);
    }
    const i = table.columns.indexOf(e.name);
    if (i < 0) throw new SqlError('unknown-column', `no column ${e.name}`);
    return i;
  };
  const checkColumns = (expr: Expr): void =>
    walk(expr, (e) => {
      if (e.kind === 'column') columnIndex(e);
    });

  // Output columns, with `*` expanded to the table's columns.
  const outputs: { expr: Expr; name: string }[] = stmt.items.flatMap((item) =>
    item.kind === 'star'
      ? table.columns.map((name) => ({ expr: { kind: 'column', qualifier: null, name } as Expr, name }))
      : [{ expr: item.expr, name: outputName(item.expr, item.alias) }],
  );

  // ORDER BY keys: an integer literal is a position, a bare name of an output column
  // refers to it, anything else is an expression.
  const sortKeys: SortKey[] = stmt.orderBy.map((item): SortKey => {
    const e = item.expr;
    if (e.kind === 'literal' && typeof e.value === 'number' && Number.isInteger(e.value)) {
      return { kind: 'output', index: e.value - 1, item };
    }
    if (e.kind === 'column' && e.qualifier === null) {
      const index = outputs.findIndex((o) => o.name === e.name);
      if (index >= 0) return { kind: 'output', index, item };
    }
    return { kind: 'expr', expr: e, item };
  });
  const sortExprs = sortKeys.flatMap((k) => (k.kind === 'expr' ? [k.expr] : []));

  // 1. unknown-column
  const everyExpr = [
    ...outputs.map((o) => o.expr),
    ...(stmt.where === null ? [] : [stmt.where]),
    ...stmt.groupBy,
    ...(stmt.having === null ? [] : [stmt.having]),
    ...sortExprs,
  ];
  everyExpr.forEach(checkColumns);

  // 2. invalid-aggregate
  if (stmt.where !== null && containsAggregate(stmt.where)) throw new SqlError('invalid-aggregate', 'aggregate in WHERE');
  if (stmt.groupBy.some(containsAggregate)) throw new SqlError('invalid-aggregate', 'aggregate in GROUP BY');
  everyExpr.forEach(checkNestedAggregates);

  // 3. invalid-order-by
  for (const k of sortKeys) {
    if (k.kind === 'output' && (k.index < 0 || k.index >= outputs.length)) {
      throw new SqlError('invalid-order-by', `ORDER BY position ${k.index + 1} is out of range`);
    }
  }

  // 4. ungrouped-column
  const grouped =
    stmt.groupBy.length > 0 ||
    stmt.having !== null ||
    outputs.some((o) => containsAggregate(o.expr)) ||
    sortExprs.some(containsAggregate);
  if (grouped) {
    for (const o of outputs) checkGrouped(o.expr, stmt.groupBy);
    if (stmt.having !== null) checkGrouped(stmt.having, stmt.groupBy);
    for (const e of sortExprs) checkGrouped(e, stmt.groupBy);
  }

  // ---- execution ----

  const rows = table.rows.filter(
    (row) => stmt.where === null || expectBoolean(evaluate(stmt.where, { row, group: null }, columnIndex), 'WHERE') === true,
  );

  // Each source of an output row: the context its expressions are evaluated in.
  let contexts: Context[];
  if (!grouped) {
    contexts = rows.map((row) => ({ row, group: null }));
  } else if (stmt.groupBy.length === 0) {
    contexts = [{ row: rows[0] ?? table.columns.map(() => null), group: rows }];
  } else {
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const key = JSON.stringify(stmt.groupBy.map((g) => valueKey(evaluate(g, { row, group: null }, columnIndex))));
      const existing = groups.get(key);
      if (existing === undefined) groups.set(key, [row]);
      else existing.push(row);
    }
    contexts = [...groups.values()].flatMap((group) => {
      const [first] = group;
      return first === undefined ? [] : [{ row: first, group }];
    });
  }
  if (stmt.having !== null) {
    const having = stmt.having;
    contexts = contexts.filter((ctx) => expectBoolean(evaluate(having, ctx, columnIndex), 'HAVING') === true);
  }

  const produced = contexts.map((ctx) => {
    const values = outputs.map((o) => evaluate(o.expr, ctx, columnIndex));
    const keys = sortKeys.map((k) => (k.kind === 'output' ? (values[k.index] ?? null) : evaluate(k.expr, ctx, columnIndex)));
    return { values, keys };
  });

  // A key whose non-NULL values are of more than one type cannot be ordered.
  sortKeys.forEach((_, i) => {
    const types = new Set(produced.flatMap((p) => {
      const v = p.keys[i] ?? null;
      return v === null ? [] : [typeOf(v)];
    }));
    if (types.size > 1) throw new SqlError('type-error', `ORDER BY key ${i + 1} mixes ${[...types].join(' and ')}`);
  });

  const sorted = produced
    .map((p, position) => ({ ...p, position }))
    .sort((a, b) => {
      for (const [i, k] of sortKeys.entries()) {
        const x = a.keys[i] ?? null;
        const y = b.keys[i] ?? null;
        if (x === null && y === null) continue;
        const nullsFirst = (k.item.nulls ?? (k.item.direction === 'ASC' ? 'LAST' : 'FIRST')) === 'FIRST';
        if (x === null) return nullsFirst ? -1 : 1;
        if (y === null) return nullsFirst ? 1 : -1;
        const c = compareValues(x, y);
        if (c !== 0) return k.item.direction === 'ASC' ? c : -c;
      }
      return a.position - b.position;
    });

  const start = stmt.offset ?? 0;
  const end = stmt.limit === null ? undefined : start + stmt.limit;
  return { columns: outputs.map((o) => o.name), rows: sorted.slice(start, end).map((p) => p.values) };
}
