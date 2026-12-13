// Recursive-descent parser for Tiny. `parse(source)` returns a Program or throws ParseError.
//
// Grammar (EBNF; lowest precedence first in the expression rules):
//
//   program      = stmt* EOF
//   stmt         = letStmt | fnDecl | ifStmt | whileStmt | returnStmt
//                | 'break' ';' | 'continue' ';' | block | expr ';'
//   letStmt      = 'let' IDENT '=' expr ';'
//   fnDecl       = 'fn' IDENT '(' params ')' block        (a statement starting `fn (` is an expression)
//   ifStmt       = 'if' expr block ( 'else' ( ifStmt | block ) )?
//   whileStmt    = 'while' expr block
//   returnStmt   = 'return' expr? ';'
//   block        = '{' stmt* '}'
//   params       = ( IDENT ( ',' IDENT )* )?
//
//   expr         = assignment
//   assignment   = ( IDENT | postfix '[' expr ']' ) '=' assignment      (right-associative)
//                | conditional
//   conditional  = or ( '?' expr ':' conditional )?
//   or           = and ( 'or' and )*
//   and          = equality ( 'and' equality )*
//   equality     = comparison ( ( '==' | '!=' ) comparison )*
//   comparison   = additive ( ( '<' | '<=' | '>' | '>=' ) additive )*
//   additive     = multiplicative ( ( '+' | '-' ) multiplicative )*
//   multiplicative = unary ( ( '*' | '/' | '%' ) unary )*
//   unary        = ( '-' | 'not' ) unary | postfix
//   postfix      = primary ( '(' args ')' | '[' expr ']' )*
//   args         = ( expr ( ',' expr )* )?
//   primary      = INT | FLOAT | STRING | 'true' | 'false' | 'nil' | IDENT
//                | '(' expr ')' | '[' args ']' | lambda
//   lambda       = 'fn' '(' params ')' ( block | '=>' expr )
//
// All binary operators are left-associative. `-5` is unary minus applied to the int 5.
import type { Block, Expr, IfStmt, Program, Stmt } from './ast.ts';
import { ParseError } from './errors.ts';
import { type Token, tokenize } from './lexer.ts';

export function parse(source: string): Program {
  return new Parser(tokenize(source)).program();
}

class Parser {
  private pos = 0;
  // Number of function bodies we are inside, and whether the innermost enclosing
  // function-or-loop boundary is a loop.
  private functionDepth = 0;
  private inLoop = false;

  constructor(private readonly tokens: readonly Token[]) {}

  program(): Program {
    const body: Stmt[] = [];
    while (!this.atEof()) body.push(this.statement());
    return { body };
  }

  // ---- statements ----

  private statement(): Stmt {
    const t = this.peek();
    if (t.kind === 'keyword') {
      if (t.text === 'let') return this.letStatement();
      if (t.text === 'fn' && this.peekAt(1).kind === 'ident') return this.fnDeclaration();
      if (t.text === 'if') return this.ifStatement();
      if (t.text === 'while') return this.whileStatement();
      if (t.text === 'return') return this.returnStatement();
      if (t.text === 'break' || t.text === 'continue') {
        this.next();
        if (!this.inLoop) throw this.errorAt(t, `'${t.text}' outside a loop`);
        this.expectPunct(';');
        return t.text === 'break' ? { kind: 'break' } : { kind: 'continue' };
      }
    }
    if (this.isPunct('{')) return this.block();
    const expr = this.expression();
    this.expectPunct(';');
    return { kind: 'expr', expr };
  }

  private letStatement(): Stmt {
    this.expectKeyword('let');
    const name = this.expectIdent();
    this.expectPunct('=');
    const init = this.expression();
    this.expectPunct(';');
    return { kind: 'let', name, init };
  }

  private fnDeclaration(): Stmt {
    this.expectKeyword('fn');
    const name = this.expectIdent();
    const params = this.parameters();
    const body = this.functionBody(() => this.block());
    return { kind: 'fnDecl', name, params, body };
  }

  private ifStatement(): IfStmt {
    this.expectKeyword('if');
    const cond = this.expression();
    const then = this.block();
    let otherwise: Block | IfStmt | null = null;
    if (this.isKeyword('else')) {
      this.next();
      otherwise = this.isKeyword('if') ? this.ifStatement() : this.block();
    }
    return { kind: 'if', cond, then, otherwise };
  }

  private whileStatement(): Stmt {
    this.expectKeyword('while');
    const cond = this.expression();
    const saved = this.inLoop;
    this.inLoop = true;
    try {
      return { kind: 'while', cond, body: this.block() };
    } finally {
      this.inLoop = saved;
    }
  }

  private returnStatement(): Stmt {
    const t = this.expectKeyword('return');
    if (this.functionDepth === 0) throw this.errorAt(t, `'return' outside a function`);
    if (this.isPunct(';')) {
      this.next();
      return { kind: 'return', value: null };
    }
    const value = this.expression();
    this.expectPunct(';');
    return { kind: 'return', value };
  }

  private block(): Block {
    this.expectPunct('{');
    const body: Stmt[] = [];
    while (!this.isPunct('}')) {
      if (this.atEof()) throw this.errorAt(this.peek(), `expected '}'`);
      body.push(this.statement());
    }
    this.next();
    return { kind: 'block', body };
  }

  private parameters(): string[] {
    this.expectPunct('(');
    const params: string[] = [];
    if (!this.isPunct(')')) {
      for (;;) {
        const t = this.peek();
        const name = this.expectIdent();
        if (params.includes(name)) throw this.errorAt(t, `duplicate parameter '${name}'`);
        params.push(name);
        if (!this.isPunct(',')) break;
        this.next();
      }
    }
    this.expectPunct(')');
    return params;
  }

  // Parses a function body: inside it, `return` is allowed and `break`/`continue` are not
  // (until a nested loop).
  private functionBody<T>(parseBody: () => T): T {
    const savedLoop = this.inLoop;
    this.functionDepth++;
    this.inLoop = false;
    try {
      return parseBody();
    } finally {
      this.functionDepth--;
      this.inLoop = savedLoop;
    }
  }

  // ---- expressions ----

  private expression(): Expr {
    return this.assignment();
  }

  private assignment(): Expr {
    const start = this.peek();
    const target = this.conditional();
    if (!this.isPunct('=')) return target;
    this.next();
    const value = this.assignment();
    if (target.kind === 'var') return { kind: 'assign', name: target.name, value };
    if (target.kind === 'index') return { kind: 'assignIndex', target: target.target, index: target.index, value };
    throw this.errorAt(start, 'invalid assignment target');
  }

  private conditional(): Expr {
    const cond = this.or();
    if (!this.isPunct('?')) return cond;
    this.next();
    const then = this.expression();
    this.expectPunct(':');
    const otherwise = this.conditional();
    return { kind: 'conditional', cond, then, otherwise };
  }

  private or(): Expr {
    let left = this.and();
    while (this.isKeyword('or')) {
      this.next();
      left = { kind: 'logical', op: 'or', left, right: this.and() };
    }
    return left;
  }

  private and(): Expr {
    let left = this.equality();
    while (this.isKeyword('and')) {
      this.next();
      left = { kind: 'logical', op: 'and', left, right: this.equality() };
    }
    return left;
  }

  private equality(): Expr {
    let left = this.comparison();
    for (;;) {
      const op = this.matchPunct('==', '!=');
      if (op === null) return left;
      left = { kind: 'binary', op, left, right: this.comparison() };
    }
  }

  private comparison(): Expr {
    let left = this.additive();
    for (;;) {
      const op = this.matchPunct('<', '<=', '>', '>=');
      if (op === null) return left;
      left = { kind: 'binary', op, left, right: this.additive() };
    }
  }

  private additive(): Expr {
    let left = this.multiplicative();
    for (;;) {
      const op = this.matchPunct('+', '-');
      if (op === null) return left;
      left = { kind: 'binary', op, left, right: this.multiplicative() };
    }
  }

  private multiplicative(): Expr {
    let left = this.unary();
    for (;;) {
      const op = this.matchPunct('*', '/', '%');
      if (op === null) return left;
      left = { kind: 'binary', op, left, right: this.unary() };
    }
  }

  private unary(): Expr {
    if (this.isPunct('-')) {
      this.next();
      return { kind: 'unary', op: '-', operand: this.unary() };
    }
    if (this.isKeyword('not')) {
      this.next();
      return { kind: 'unary', op: 'not', operand: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Expr {
    let expr = this.primary();
    for (;;) {
      if (this.isPunct('(')) {
        this.next();
        const args = this.argumentList(')');
        expr = { kind: 'call', callee: expr, args };
      } else if (this.isPunct('[')) {
        this.next();
        const index = this.expression();
        this.expectPunct(']');
        expr = { kind: 'index', target: expr, index };
      } else {
        return expr;
      }
    }
  }

  private argumentList(close: ')' | ']'): Expr[] {
    const args: Expr[] = [];
    if (!this.isPunct(close)) {
      for (;;) {
        args.push(this.expression());
        if (!this.isPunct(',')) break;
        this.next();
      }
    }
    this.expectPunct(close);
    return args;
  }

  private primary(): Expr {
    const t = this.next();
    switch (t.kind) {
      case 'int':
        return { kind: 'int', value: t.text };
      case 'float':
        return { kind: 'float', value: t.text };
      case 'string':
        return { kind: 'string', value: t.text };
      case 'ident':
        return { kind: 'var', name: t.text };
      case 'keyword':
        if (t.text === 'true' || t.text === 'false') return { kind: 'bool', value: t.text === 'true' };
        if (t.text === 'nil') return { kind: 'nil' };
        if (t.text === 'fn') return this.lambdaAfterFn();
        throw this.errorAt(t, `unexpected '${t.text}'`);
      case 'punct':
        if (t.text === '(') {
          const inner = this.expression();
          this.expectPunct(')');
          return inner;
        }
        if (t.text === '[') return { kind: 'list', items: this.argumentList(']') };
        throw this.errorAt(t, `unexpected '${t.text}'`);
      case 'eof':
        throw this.errorAt(t, 'unexpected end of input');
      default: {
        const unreachable: never = t.kind;
        throw this.errorAt(t, `unexpected token ${String(unreachable)}`);
      }
    }
  }

  private lambdaAfterFn(): Expr {
    const params = this.parameters();
    return this.functionBody((): Expr => {
      if (this.isPunct('=>')) {
        this.next();
        return { kind: 'lambda', params, body: { kind: 'arrow', expr: this.expression() } };
      }
      return { kind: 'lambda', params, body: this.block() };
    });
  }

  // ---- token helpers ----

  private peek(): Token {
    return this.peekAt(0);
  }

  private peekAt(offset: number): Token {
    const t = this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
    if (t === undefined) throw new ParseError('no tokens', 1, 1);
    return t;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== 'eof') this.pos++;
    return t;
  }

  private atEof(): boolean {
    return this.peek().kind === 'eof';
  }

  private isPunct(text: string): boolean {
    const t = this.peek();
    return t.kind === 'punct' && t.text === text;
  }

  private isKeyword(text: string): boolean {
    const t = this.peek();
    return t.kind === 'keyword' && t.text === text;
  }

  private matchPunct<const P extends string>(...ops: readonly P[]): P | null {
    const t = this.peek();
    if (t.kind !== 'punct') return null;
    const op = ops.find((o) => o === t.text);
    if (op === undefined) return null;
    this.next();
    return op;
  }

  private expectPunct(text: string): Token {
    const t = this.peek();
    if (t.kind !== 'punct' || t.text !== text) throw this.errorAt(t, `expected '${text}'`);
    return this.next();
  }

  private expectKeyword(text: string): Token {
    const t = this.peek();
    if (t.kind !== 'keyword' || t.text !== text) throw this.errorAt(t, `expected '${text}'`);
    return this.next();
  }

  private expectIdent(): string {
    const t = this.peek();
    if (t.kind !== 'ident') throw this.errorAt(t, 'expected an identifier');
    return this.next().text;
  }

  private errorAt(t: Token, message: string): ParseError {
    const found = t.kind === 'eof' ? 'end of input' : `'${t.text}'`;
    return new ParseError(`${message} (found ${found})`, t.line, t.col);
  }
}
