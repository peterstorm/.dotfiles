// Syntax tree of a SELECT statement, as produced by parser.ts, plus three helpers the
// engine relies on: formatExpr (canonical text; names unaliased output columns),
// exprEquals (matches expressions against GROUP BY) and childrenOf (direct subexpressions).
import type { Value } from './types.ts';

export type BinaryOp =
  | '+' | '-' | '*' | '/' | '%' | '||'
  | '=' | '<>' | '<' | '<=' | '>' | '>='
  | 'AND' | 'OR';

export type AggregateFn = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
export type ScalarFn = 'LOWER' | 'UPPER' | 'LENGTH' | 'ABS' | 'COALESCE';

export type Expr =
  | Readonly<{ kind: 'literal'; value: Value }>
  // `name` or `qualifier.name`
  | Readonly<{ kind: 'column'; qualifier: string | null; name: string }>
  | Readonly<{ kind: 'unary'; op: '-' | 'NOT'; operand: Expr }>
  | Readonly<{ kind: 'binary'; op: BinaryOp; left: Expr; right: Expr }>
  // `operand IS NULL`, or `IS NOT NULL` when negated
  | Readonly<{ kind: 'isNull'; operand: Expr; negated: boolean }>
  // `operand IN (list…)`, or `NOT IN` when negated; the list is never empty
  | Readonly<{ kind: 'in'; operand: Expr; list: readonly Expr[]; negated: boolean }>
  // `operand BETWEEN low AND high`, or `NOT BETWEEN` when negated
  | Readonly<{ kind: 'between'; operand: Expr; low: Expr; high: Expr; negated: boolean }>
  // `operand LIKE pattern`, or `NOT LIKE` when negated
  | Readonly<{ kind: 'like'; operand: Expr; pattern: Expr; negated: boolean }>
  // `CASE WHEN c THEN r … [ELSE e] END` (searched CASE only)
  | Readonly<{ kind: 'case'; whens: readonly Readonly<{ when: Expr; then: Expr }>[]; otherwise: Expr | null }>
  // COUNT(*) has arg '*'. `distinct` (COUNT(DISTINCT x)) only ever occurs with COUNT.
  | Readonly<{ kind: 'aggregate'; fn: AggregateFn; arg: Expr | '*'; distinct: boolean }>
  // Scalar functions. COALESCE has one or more arguments, the others exactly one.
  | Readonly<{ kind: 'call'; fn: ScalarFn; args: readonly Expr[] }>;

export type SelectItem =
  | Readonly<{ kind: 'star' }>
  | Readonly<{ kind: 'expr'; expr: Expr; alias: string | null }>;

export type OrderItem = Readonly<{
  expr: Expr;
  direction: 'ASC' | 'DESC';
  // null when the query does not say NULLS FIRST / NULLS LAST.
  nulls: 'FIRST' | 'LAST' | null;
}>;

export type Select = Readonly<{
  items: readonly SelectItem[];
  from: Readonly<{ table: string; alias: string | null }>;
  where: Expr | null;
  groupBy: readonly Expr[];
  having: Expr | null;
  orderBy: readonly OrderItem[];
  // Non-negative integers, or null when absent.
  limit: number | null;
  offset: number | null;
}>;

// Direct subexpressions of EXPR, in source order. COUNT(*) has none.
export function childrenOf(expr: Expr): readonly Expr[] {
  switch (expr.kind) {
    case 'literal':
    case 'column':
      return [];
    case 'unary':
      return [expr.operand];
    case 'binary':
      return [expr.left, expr.right];
    case 'isNull':
      return [expr.operand];
    case 'in':
      return [expr.operand, ...expr.list];
    case 'between':
      return [expr.operand, expr.low, expr.high];
    case 'like':
      return [expr.operand, expr.pattern];
    case 'case':
      return [...expr.whens.flatMap((w) => [w.when, w.then]), ...(expr.otherwise === null ? [] : [expr.otherwise])];
    case 'aggregate':
      return expr.arg === '*' ? [] : [expr.arg];
    case 'call':
      return expr.args;
    default: {
      const unreachable: never = expr;
      throw new Error(`unknown expression ${JSON.stringify(unreachable)}`);
    }
  }
}

// Binding strength, used to parenthesise minimally. Higher binds tighter.
const PRECEDENCE: Readonly<Record<BinaryOp, number>> = {
  OR: 1, AND: 2,
  '=': 4, '<>': 4, '<': 4, '<=': 4, '>': 4, '>=': 4,
  '||': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7,
};
const NOT_PRECEDENCE = 3;
const PREDICATE_PRECEDENCE = 4;
const NEGATE_PRECEDENCE = 8;
const ATOM_PRECEDENCE = 9;

const precedenceOf = (expr: Expr): number => {
  if (expr.kind === 'binary') return PRECEDENCE[expr.op];
  if (expr.kind === 'unary') return expr.op === 'NOT' ? NOT_PRECEDENCE : NEGATE_PRECEDENCE;
  if (expr.kind === 'isNull' || expr.kind === 'in' || expr.kind === 'between' || expr.kind === 'like') {
    return PREDICATE_PRECEDENCE;
  }
  return ATOM_PRECEDENCE;
};

const formatValue = (value: Value): string => {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return String(value);
  return `'${value.replaceAll("'", "''")}'`;
};

// Canonical SQL text of EXPR: keywords and function names upper case, identifiers as
// written, single spaces around binary operators, `, ` between arguments, and
// parentheses only where precedence requires them. `a+1`, `(a + 1)` and `a + 1` all
// format as `a + 1`; `(a + 1) * 2` keeps its parentheses; `x != 1` formats as `x <> 1`.
export function formatExpr(expr: Expr): string {
  // Formats CHILD, wrapped in parentheses if it binds less tightly than MIN.
  const sub = (child: Expr, min: number): string => {
    const text = formatExpr(child);
    return precedenceOf(child) < min ? `(${text})` : text;
  };
  const not = (negated: boolean): string => (negated ? 'NOT ' : '');
  switch (expr.kind) {
    case 'literal':
      return formatValue(expr.value);
    case 'column':
      return expr.qualifier === null ? expr.name : `${expr.qualifier}.${expr.name}`;
    case 'unary':
      return expr.op === 'NOT' ? `NOT ${sub(expr.operand, NOT_PRECEDENCE)}` : `-${sub(expr.operand, NEGATE_PRECEDENCE)}`;
    case 'binary': {
      const p = PRECEDENCE[expr.op];
      // Left-associative; comparisons do not chain, so both sides must bind tighter.
      const leftMin = p === PREDICATE_PRECEDENCE ? p + 1 : p;
      return `${sub(expr.left, leftMin)} ${expr.op} ${sub(expr.right, p + 1)}`;
    }
    case 'isNull':
      return `${sub(expr.operand, PREDICATE_PRECEDENCE + 1)} IS ${not(expr.negated)}NULL`;
    case 'in':
      return `${sub(expr.operand, PREDICATE_PRECEDENCE + 1)} ${not(expr.negated)}IN (${expr.list.map(formatExpr).join(', ')})`;
    case 'between':
      return `${sub(expr.operand, PREDICATE_PRECEDENCE + 1)} ${not(expr.negated)}BETWEEN ${sub(expr.low, PREDICATE_PRECEDENCE + 1)} AND ${sub(expr.high, PREDICATE_PRECEDENCE + 1)}`;
    case 'like':
      return `${sub(expr.operand, PREDICATE_PRECEDENCE + 1)} ${not(expr.negated)}LIKE ${sub(expr.pattern, PREDICATE_PRECEDENCE + 1)}`;
    case 'case': {
      const whens = expr.whens.map((w) => `WHEN ${formatExpr(w.when)} THEN ${formatExpr(w.then)}`).join(' ');
      const otherwise = expr.otherwise === null ? '' : ` ELSE ${formatExpr(expr.otherwise)}`;
      return `CASE ${whens}${otherwise} END`;
    }
    case 'aggregate':
      return `${expr.fn}(${expr.distinct ? 'DISTINCT ' : ''}${expr.arg === '*' ? '*' : formatExpr(expr.arg)})`;
    case 'call':
      return `${expr.fn}(${expr.args.map(formatExpr).join(', ')})`;
    default: {
      const unreachable: never = expr;
      throw new Error(`unknown expression ${JSON.stringify(unreachable)}`);
    }
  }
}

// Removes every column qualifier (`t.a` becomes `a`).
const unqualified = (expr: Expr): Expr => {
  switch (expr.kind) {
    case 'column':
      return { kind: 'column', qualifier: null, name: expr.name };
    case 'literal':
      return expr;
    case 'unary':
      return { ...expr, operand: unqualified(expr.operand) };
    case 'binary':
      return { ...expr, left: unqualified(expr.left), right: unqualified(expr.right) };
    case 'isNull':
      return { ...expr, operand: unqualified(expr.operand) };
    case 'in':
      return { ...expr, operand: unqualified(expr.operand), list: expr.list.map(unqualified) };
    case 'between':
      return { ...expr, operand: unqualified(expr.operand), low: unqualified(expr.low), high: unqualified(expr.high) };
    case 'like':
      return { ...expr, operand: unqualified(expr.operand), pattern: unqualified(expr.pattern) };
    case 'case':
      return {
        ...expr,
        whens: expr.whens.map((w) => ({ when: unqualified(w.when), then: unqualified(w.then) })),
        otherwise: expr.otherwise === null ? null : unqualified(expr.otherwise),
      };
    case 'aggregate':
      return expr.arg === '*' ? expr : { ...expr, arg: unqualified(expr.arg) };
    case 'call':
      return { ...expr, args: expr.args.map(unqualified) };
    default: {
      const unreachable: never = expr;
      throw new Error(`unknown expression ${JSON.stringify(unreachable)}`);
    }
  }
};

// Whether A and B are the same expression for grouping purposes: equal canonical text
// once column qualifiers are dropped (a query reads one table, so `t.a` and `a` are the
// same column). `a+1` equals `(a + 1)`; `a + 1` does not equal `1 + a`.
export function exprEquals(a: Expr, b: Expr): boolean {
  return formatExpr(unqualified(a)) === formatExpr(unqualified(b));
}
