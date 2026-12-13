// SELECT evaluator. First cut: handles simple filtered, sorted queries.
// GROUP BY, HAVING and aggregates are not written yet.
import type { Expr } from './ast.ts';
import { SqlError } from './errors.ts';
import { parse } from './parser.ts';
import type { Database, QueryResult, Value } from './types.ts';

type Row = readonly Value[];

const likeRegExp = (pattern: string): RegExp =>
  new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('%', '.*').replaceAll('_', '.')}$`);

export function query(db: Database, sql: string): QueryResult {
  const stmt = parse(sql);
  const table = db[stmt.from.table];
  if (table === undefined) throw new SqlError('unknown-table', `no table ${stmt.from.table}`);
  if (stmt.groupBy.length > 0 || stmt.having !== null) throw new Error('GROUP BY is not implemented yet');

  const column = (name: string): number => {
    const i = table.columns.indexOf(name);
    if (i < 0) throw new SqlError('unknown-column', `no column ${name}`);
    return i;
  };

  const evaluate = (expr: Expr, row: Row): Value => {
    switch (expr.kind) {
      case 'literal':
        return expr.value;
      case 'column':
        return row[column(expr.name)] ?? null;
      case 'unary':
        return expr.op === 'NOT' ? !evaluate(expr.operand, row) : -(evaluate(expr.operand, row) as number);
      case 'binary': {
        const l = evaluate(expr.left, row) as number;
        const r = evaluate(expr.right, row) as number;
        switch (expr.op) {
          case 'AND':
            return l && r;
          case 'OR':
            return l || r;
          case '=':
            return l === r;
          case '<>':
            return l !== r;
          case '<':
            return l < r;
          case '<=':
            return l <= r;
          case '>':
            return l > r;
          case '>=':
            return l >= r;
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case '/':
            return l / r;
          case '%':
            return l % r;
          case '||':
            return String(l) + String(r);
          default: {
            const unreachable: never = expr;
            throw new Error(`unknown operator ${JSON.stringify(unreachable)}`);
          }
        }
      }
      case 'isNull':
        return (evaluate(expr.operand, row) === null) !== expr.negated;
      case 'in': {
        const found = expr.list.map((e) => evaluate(e, row)).includes(evaluate(expr.operand, row));
        return found !== expr.negated;
      }
      case 'between': {
        const v = evaluate(expr.operand, row) as number;
        const inside = v >= (evaluate(expr.low, row) as number) && v <= (evaluate(expr.high, row) as number);
        return inside !== expr.negated;
      }
      case 'like':
        return likeRegExp(String(evaluate(expr.pattern, row))).test(String(evaluate(expr.operand, row))) !== expr.negated;
      case 'case': {
        for (const w of expr.whens) if (evaluate(w.when, row)) return evaluate(w.then, row);
        return expr.otherwise === null ? null : evaluate(expr.otherwise, row);
      }
      case 'call': {
        const args = expr.args.map((a) => evaluate(a, row));
        switch (expr.fn) {
          case 'LOWER':
            return String(args[0]).toLowerCase();
          case 'UPPER':
            return String(args[0]).toUpperCase();
          case 'LENGTH':
            return String(args[0]).length;
          case 'ABS':
            return Math.abs(args[0] as number);
          case 'COALESCE':
            return args.find((a) => a !== null) ?? null;
          default: {
            const unreachable: never = expr;
            throw new Error(`unknown function ${JSON.stringify(unreachable)}`);
          }
        }
      }
      case 'aggregate':
        throw new Error('aggregates are not implemented yet');
      default: {
        const unreachable: never = expr;
        throw new Error(`unknown expression ${JSON.stringify(unreachable)}`);
      }
    }
  };

  const outputs = stmt.items.flatMap((item) =>
    item.kind === 'star'
      ? table.columns.map((name) => ({ expr: { kind: 'column', qualifier: null, name } as Expr, name }))
      : [{ expr: item.expr, name: item.alias ?? (item.expr.kind === 'column' ? item.expr.name : '?column?') }],
  );

  let rows = table.rows.filter((row) => stmt.where === null || evaluate(stmt.where, row));

  if (stmt.orderBy.length > 0) {
    rows = [...rows].sort((a, b) => {
      for (const key of stmt.orderBy) {
        const x = evaluate(key.expr, a) as number;
        const y = evaluate(key.expr, b) as number;
        if (x < y) return key.direction === 'ASC' ? -1 : 1;
        if (x > y) return key.direction === 'ASC' ? 1 : -1;
      }
      return 0;
    });
  }

  if (stmt.limit !== null) rows = rows.slice(0, stmt.limit);
  if (stmt.offset !== null) rows = rows.slice(stmt.offset);

  return {
    columns: outputs.map((o) => o.name),
    rows: rows.map((row) => outputs.map((o) => evaluate(o.expr, row))),
  };
}

