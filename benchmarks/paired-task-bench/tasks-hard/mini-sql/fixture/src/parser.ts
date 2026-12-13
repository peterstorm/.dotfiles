// Recursive-descent parser for one SELECT statement. `parse(sql)` returns a Select or
// throws SqlError('parse-error').
//
// Grammar (keywords in any case; lowest precedence first in the expression rules):
//
//   select     = 'SELECT' item ( ',' item )*
//                'FROM' IDENT ( 'AS' IDENT )?
//                ( 'WHERE' expr )?
//                ( 'GROUP' 'BY' expr ( ',' expr )* )?
//                ( 'HAVING' expr )?
//                ( 'ORDER' 'BY' order ( ',' order )* )?
//                ( 'LIMIT' INTEGER )?
//                ( 'OFFSET' INTEGER )?
//                ';'? EOF
//   item       = '*' | expr ( 'AS' IDENT )?
//   order      = expr ( 'ASC' | 'DESC' )? ( 'NULLS' ( 'FIRST' | 'LAST' ) )?
//
//   expr       = or
//   or         = and ( 'OR' and )*
//   and        = not ( 'AND' not )*
//   not        = 'NOT' not | predicate
//   predicate  = concat ( ( '=' | '<>' | '!=' | '<' | '<=' | '>' | '>=' ) concat
//                       | 'IS' 'NOT'? 'NULL'
//                       | 'NOT'? 'IN' '(' expr ( ',' expr )* ')'
//                       | 'NOT'? 'BETWEEN' concat 'AND' concat
//                       | 'NOT'? 'LIKE' concat )?             (at most one: no chaining)
//   concat     = additive ( '||' additive )*
//   additive   = multiplicative ( ( '+' | '-' ) multiplicative )*
//   multiplicative = unary ( ( '*' | '/' | '%' ) unary )*
//   unary      = '-' unary | primary
//   primary    = NUMBER | STRING | 'TRUE' | 'FALSE' | 'NULL'
//              | '(' expr ')'
//              | 'CASE' ( 'WHEN' expr 'THEN' expr )+ ( 'ELSE' expr )? 'END'
//              | FUNCTION '(' args ')'
//              | IDENT ( '.' IDENT )?                       (a column, optionally qualified)
//   FUNCTION   = an IDENT directly followed by '(' and naming, in any case:
//                COUNT '(' ( '*' | 'DISTINCT'? expr ) ')'
//                SUM | AVG | MIN | MAX '(' expr ')'
//                LOWER | UPPER | LENGTH | ABS '(' expr ')'
//                COALESCE '(' expr ( ',' expr )* ')'
//                Any other function name, or a wrong argument count, is a parse error.
//
// All binary operators are left-associative. `!=` is read as `<>`. INTEGER is a NUMBER
// without a fractional part.
import type { AggregateFn, Expr, OrderItem, ScalarFn, Select, SelectItem } from './ast.ts';
import { SqlError } from './errors.ts';
import { type Token, tokenize } from './lexer.ts';

export function parse(sql: string): Select {
  return new Parser(tokenize(sql)).select();
}

const AGGREGATES: ReadonlySet<string> = new Set<AggregateFn>(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);
const SCALARS: ReadonlySet<string> = new Set<ScalarFn>(['LOWER', 'UPPER', 'LENGTH', 'ABS', 'COALESCE']);
const COMPARISONS = ['=', '<>', '<', '<=', '>', '>='] as const;

class Parser {
  private pos = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  select(): Select {
    this.expectKeyword('SELECT');
    const items: SelectItem[] = [this.selectItem()];
    while (this.acceptPunct(',')) items.push(this.selectItem());

    this.expectKeyword('FROM');
    const table = this.expectIdent();
    const alias = this.acceptKeyword('AS') ? this.expectIdent() : null;

    const where = this.acceptKeyword('WHERE') ? this.expression() : null;

    const groupBy: Expr[] = [];
    if (this.acceptKeyword('GROUP')) {
      this.expectKeyword('BY');
      groupBy.push(this.expression());
      while (this.acceptPunct(',')) groupBy.push(this.expression());
    }

    const having = this.acceptKeyword('HAVING') ? this.expression() : null;

    const orderBy: OrderItem[] = [];
    if (this.acceptKeyword('ORDER')) {
      this.expectKeyword('BY');
      orderBy.push(this.orderItem());
      while (this.acceptPunct(',')) orderBy.push(this.orderItem());
    }

    const limit = this.acceptKeyword('LIMIT') ? this.integer() : null;
    const offset = this.acceptKeyword('OFFSET') ? this.integer() : null;
    this.acceptPunct(';');
    if (this.peek().kind !== 'eof') throw this.error('expected end of statement');

    return { items, from: { table, alias }, where, groupBy, having, orderBy, limit, offset };
  }

  private selectItem(): SelectItem {
    if (this.acceptPunct('*')) return { kind: 'star' };
    const expr = this.expression();
    const alias = this.acceptKeyword('AS') ? this.expectIdent() : null;
    return { kind: 'expr', expr, alias };
  }

  private orderItem(): OrderItem {
    const expr = this.expression();
    let direction: 'ASC' | 'DESC' = 'ASC';
    if (this.acceptKeyword('DESC')) direction = 'DESC';
    else this.acceptKeyword('ASC');
    let nulls: 'FIRST' | 'LAST' | null = null;
    if (this.acceptKeyword('NULLS')) {
      if (this.acceptKeyword('FIRST')) nulls = 'FIRST';
      else if (this.acceptKeyword('LAST')) nulls = 'LAST';
      else throw this.error('expected FIRST or LAST');
    }
    return { expr, direction, nulls };
  }

  private integer(): number {
    const t = this.next();
    if (t.kind !== 'number' || t.text.includes('.')) throw this.errorAt(t, 'expected an integer');
    return Number(t.text);
  }

  // ---- expressions ----

  private expression(): Expr {
    return this.or();
  }

  private or(): Expr {
    let left = this.and();
    while (this.acceptKeyword('OR')) left = { kind: 'binary', op: 'OR', left, right: this.and() };
    return left;
  }

  private and(): Expr {
    let left = this.not();
    while (this.acceptKeyword('AND')) left = { kind: 'binary', op: 'AND', left, right: this.not() };
    return left;
  }

  private not(): Expr {
    if (this.acceptKeyword('NOT')) return { kind: 'unary', op: 'NOT', operand: this.not() };
    return this.predicate();
  }

  private predicate(): Expr {
    const left = this.concat();
    const t = this.peek();
    if (t.kind === 'punct') {
      const op = COMPARISONS.find((c) => c === t.text);
      if (op !== undefined) {
        this.next();
        return { kind: 'binary', op, left, right: this.concat() };
      }
      return left;
    }
    if (this.acceptKeyword('IS')) {
      const negated = this.acceptKeyword('NOT');
      this.expectKeyword('NULL');
      return { kind: 'isNull', operand: left, negated };
    }
    const negated = this.isKeyword('NOT') && ['IN', 'BETWEEN', 'LIKE'].includes(this.peekAt(1).text) && this.peekAt(1).kind === 'keyword';
    if (negated) this.next();
    if (this.acceptKeyword('IN')) {
      this.expectPunct('(');
      const list: Expr[] = [this.expression()];
      while (this.acceptPunct(',')) list.push(this.expression());
      this.expectPunct(')');
      return { kind: 'in', operand: left, list, negated };
    }
    if (this.acceptKeyword('BETWEEN')) {
      const low = this.concat();
      this.expectKeyword('AND');
      const high = this.concat();
      return { kind: 'between', operand: left, low, high, negated };
    }
    if (this.acceptKeyword('LIKE')) {
      return { kind: 'like', operand: left, pattern: this.concat(), negated };
    }
    return left;
  }

  private concat(): Expr {
    let left = this.additive();
    while (this.acceptPunct('||')) left = { kind: 'binary', op: '||', left, right: this.additive() };
    return left;
  }

  private additive(): Expr {
    let left = this.multiplicative();
    for (;;) {
      if (this.acceptPunct('+')) left = { kind: 'binary', op: '+', left, right: this.multiplicative() };
      else if (this.acceptPunct('-')) left = { kind: 'binary', op: '-', left, right: this.multiplicative() };
      else return left;
    }
  }

  private multiplicative(): Expr {
    let left = this.unary();
    for (;;) {
      if (this.acceptPunct('*')) left = { kind: 'binary', op: '*', left, right: this.unary() };
      else if (this.acceptPunct('/')) left = { kind: 'binary', op: '/', left, right: this.unary() };
      else if (this.acceptPunct('%')) left = { kind: 'binary', op: '%', left, right: this.unary() };
      else return left;
    }
  }

  private unary(): Expr {
    if (this.acceptPunct('-')) return { kind: 'unary', op: '-', operand: this.unary() };
    return this.primary();
  }

  private primary(): Expr {
    const t = this.next();
    if (t.kind === 'number') return { kind: 'literal', value: Number(t.text) };
    if (t.kind === 'string') return { kind: 'literal', value: t.text };
    if (t.kind === 'keyword') {
      if (t.text === 'TRUE') return { kind: 'literal', value: true };
      if (t.text === 'FALSE') return { kind: 'literal', value: false };
      if (t.text === 'NULL') return { kind: 'literal', value: null };
      if (t.text === 'CASE') return this.caseAfterKeyword();
      throw this.errorAt(t, `unexpected ${t.text}`);
    }
    if (t.kind === 'punct' && t.text === '(') {
      const inner = this.expression();
      this.expectPunct(')');
      return inner;
    }
    if (t.kind === 'ident') {
      if (this.isPunct('(')) return this.functionCall(t);
      if (this.acceptPunct('.')) return { kind: 'column', qualifier: t.text, name: this.expectIdent() };
      return { kind: 'column', qualifier: null, name: t.text };
    }
    throw this.errorAt(t, 'expected an expression');
  }

  private caseAfterKeyword(): Expr {
    const whens: { when: Expr; then: Expr }[] = [];
    while (this.acceptKeyword('WHEN')) {
      const when = this.expression();
      this.expectKeyword('THEN');
      whens.push({ when, then: this.expression() });
    }
    if (whens.length === 0) throw this.error('expected WHEN');
    const otherwise = this.acceptKeyword('ELSE') ? this.expression() : null;
    this.expectKeyword('END');
    return { kind: 'case', whens, otherwise };
  }

  private functionCall(name: Token): Expr {
    const fn = name.text.toUpperCase();
    this.expectPunct('(');
    if (AGGREGATES.has(fn)) {
      const aggregate = fn as AggregateFn;
      if (aggregate === 'COUNT' && this.acceptPunct('*')) {
        this.expectPunct(')');
        return { kind: 'aggregate', fn: aggregate, arg: '*', distinct: false };
      }
      const distinct = aggregate === 'COUNT' && this.acceptKeyword('DISTINCT');
      const arg = this.expression();
      this.expectPunct(')');
      return { kind: 'aggregate', fn: aggregate, arg, distinct };
    }
    if (SCALARS.has(fn)) {
      const scalar = fn as ScalarFn;
      const args: Expr[] = [this.expression()];
      while (this.acceptPunct(',')) args.push(this.expression());
      this.expectPunct(')');
      if (scalar !== 'COALESCE' && args.length !== 1) throw this.errorAt(name, `${scalar} takes one argument`);
      return { kind: 'call', fn: scalar, args };
    }
    throw this.errorAt(name, `unknown function ${name.text}`);
  }

  // ---- token helpers ----

  private peek(): Token {
    return this.peekAt(0);
  }

  private peekAt(offset: number): Token {
    const t = this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
    if (t === undefined) throw new SqlError('parse-error', 'no tokens');
    return t;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== 'eof') this.pos++;
    return t;
  }

  private isPunct(text: string): boolean {
    const t = this.peek();
    return t.kind === 'punct' && t.text === text;
  }

  private isKeyword(text: string): boolean {
    const t = this.peek();
    return t.kind === 'keyword' && t.text === text;
  }

  private acceptPunct(text: string): boolean {
    if (!this.isPunct(text)) return false;
    this.next();
    return true;
  }

  private acceptKeyword(text: string): boolean {
    if (!this.isKeyword(text)) return false;
    this.next();
    return true;
  }

  private expectPunct(text: string): void {
    if (!this.acceptPunct(text)) throw this.error(`expected '${text}'`);
  }

  private expectKeyword(text: string): void {
    if (!this.acceptKeyword(text)) throw this.error(`expected ${text}`);
  }

  private expectIdent(): string {
    const t = this.next();
    if (t.kind !== 'ident') throw this.errorAt(t, 'expected an identifier');
    return t.text;
  }

  private error(message: string): SqlError {
    return this.errorAt(this.peek(), message);
  }

  private errorAt(t: Token, message: string): SqlError {
    const found = t.kind === 'eof' ? 'end of input' : `'${t.text}'`;
    return new SqlError('parse-error', `${message} at ${t.pos} (found ${found})`);
  }
}
