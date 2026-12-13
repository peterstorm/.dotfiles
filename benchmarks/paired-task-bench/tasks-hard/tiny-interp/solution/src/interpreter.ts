// The Tiny interpreter (reference). Tree-walking, with proper tail calls: a call in tail
// position evaluates its callee and arguments, then returns a TailCall to the innermost
// `callFunction` loop instead of recursing, so a chain of tail calls runs in constant
// host stack.
import type { Block, Expr, Stmt } from './ast.ts';
import { type ErrorKind, ParseError, type RunResult } from './errors.ts';
import { parse } from './parser.ts';

type ListValue = { readonly kind: 'list'; readonly items: Value[] };
type Closure = Readonly<{
  kind: 'closure';
  name: string | null;
  params: readonly string[];
  body: Block | Readonly<{ kind: 'arrow'; expr: Expr }>;
  env: Scope;
}>;
type Builtin = Readonly<{ kind: 'builtin'; name: string; arity: number | null; call: (args: readonly Value[]) => Value }>;

// int = bigint, float = number, string, bool = boolean, nil = null.
type Value = bigint | number | string | boolean | null | ListValue | Closure | Builtin;

class TinyError extends Error {
  constructor(readonly kind: Exclude<ErrorKind, 'parse-error'>, message: string) {
    super(message);
  }
}

class Scope {
  private readonly vars = new Map<string, Value>();
  constructor(readonly parent: Scope | null) {}

  declare(name: string, value: Value): void {
    if (this.vars.has(name)) throw new TinyError('name-error', `'${name}' is already declared in this scope`);
    this.vars.set(name, value);
  }

  lookup(name: string): Value {
    for (let s: Scope | null = this; s !== null; s = s.parent) {
      const v = s.vars.get(name);
      if (v !== undefined || s.vars.has(name)) return v ?? null;
    }
    throw new TinyError('name-error', `'${name}' is not declared`);
  }

  assign(name: string, value: Value): void {
    for (let s: Scope | null = this; s !== null; s = s.parent) {
      if (s.vars.has(name)) {
        s.vars.set(name, value);
        return;
      }
    }
    throw new TinyError('name-error', `'${name}' is not declared`);
  }
}

class TailCall {
  constructor(readonly callee: Value, readonly args: readonly Value[]) {}
}

type Completion = 'normal' | 'break' | 'continue' | Readonly<{ value: Value | TailCall }>;

const typeName = (v: Value): string => {
  if (v === null) return 'nil';
  switch (typeof v) {
    case 'bigint':
      return 'int';
    case 'number':
      return 'float';
    case 'string':
      return 'string';
    case 'boolean':
      return 'bool';
    default:
      return v.kind === 'list' ? 'list' : 'function';
  }
};

const truthy = (v: Value): boolean => v !== null && v !== false;
const isNumber = (v: Value): v is bigint | number => typeof v === 'bigint' || typeof v === 'number';

const formatFloat = (x: number): string => {
  const s = String(x);
  return /^-?\d+$/.test(s) ? `${s}.0` : s;
};

const show = (v: Value, nested: boolean): string => {
  if (v === null) return 'nil';
  switch (typeof v) {
    case 'bigint':
      return v.toString();
    case 'number':
      return formatFloat(v);
    case 'string':
      return nested ? `"${v}"` : v;
    case 'boolean':
      return v ? 'true' : 'false';
    default:
      if (v.kind === 'list') return `[${v.items.map((x) => show(x, true)).join(', ')}]`;
      if (v.kind === 'closure') return v.name === null ? '<fn>' : `<fn ${v.name}>`;
      return `<builtin ${v.name}>`;
  }
};

const valuesEqual = (a: Value, b: Value): boolean => {
  if (isNumber(a) && isNumber(b)) {
    // Exact mathematical comparison: JS compares bigint with number exactly.
    // eslint-disable-next-line eqeqeq
    return typeof a === typeof b ? a === b : a == b;
  }
  return a === b;
};

const toNumber = (v: bigint | number): number => (typeof v === 'bigint' ? Number(v) : v);

const arithmetic = (op: '+' | '-' | '*' | '/' | '%', a: Value, b: Value): Value => {
  if (op === '+' && typeof a === 'string' && typeof b === 'string') return a + b;
  if (op === '+' && a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && a.kind === 'list' && b.kind === 'list') {
    return { kind: 'list', items: [...a.items, ...b.items] };
  }
  if (!isNumber(a) || !isNumber(b)) throw new TinyError('type-error', `cannot apply '${op}' to ${typeName(a)} and ${typeName(b)}`);
  if (typeof a === 'bigint' && typeof b === 'bigint') {
    switch (op) {
      case '+':
        return a + b;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/':
        if (b === 0n) throw new TinyError('division-by-zero', 'division by zero');
        return a / b;
      case '%':
        if (b === 0n) throw new TinyError('division-by-zero', 'division by zero');
        return a % b;
      default:
        return assertNever(op);
    }
  }
  const x = toNumber(a);
  const y = toNumber(b);
  switch (op) {
    case '+':
      return x + y;
    case '-':
      return x - y;
    case '*':
      return x * y;
    case '/':
      if (y === 0) throw new TinyError('division-by-zero', 'division by zero');
      return x / y;
    case '%':
      if (y === 0) throw new TinyError('division-by-zero', 'division by zero');
      return x % y;
    default:
      return assertNever(op);
  }
};

const compare = (op: '<' | '<=' | '>' | '>=', a: Value, b: Value): boolean => {
  const ok = (isNumber(a) && isNumber(b)) || (typeof a === 'string' && typeof b === 'string');
  if (!ok) throw new TinyError('type-error', `cannot compare ${typeName(a)} with ${typeName(b)}`);
  // Both numbers (bigint/number mixes compare exactly in JS) or both strings.
  const x = a as bigint | number | string;
  const y = b as bigint | number | string;
  switch (op) {
    case '<':
      return x < y;
    case '<=':
      return x <= y;
    case '>':
      return x > y;
    case '>=':
      return x >= y;
    default:
      return assertNever(op);
  }
};

function assertNever(x: never): never {
  throw new Error(`unreachable: ${String(x)}`);
}

const checkIndex = (index: Value, length: number): number => {
  if (typeof index !== 'bigint') throw new TinyError('type-error', `index must be an int, not ${typeName(index)}`);
  if (index < 0n || index >= BigInt(length)) throw new TinyError('index-error', `index ${index} out of range`);
  return Number(index);
};

class Interpreter {
  readonly output: string[] = [];
  private readonly globals: Scope;

  constructor() {
    const builtins = new Scope(null);
    const def = (name: string, arity: number | null, call: (args: readonly Value[]) => Value): void =>
      builtins.declare(name, { kind: 'builtin', name, arity, call });
    def('print', null, (args) => {
      this.output.push(args.map((a) => show(a, false)).join(' '));
      return null;
    });
    def('str', 1, ([v]) => show(v ?? null, false));
    def('len', 1, ([v]) => {
      if (typeof v === 'string') return BigInt(v.length);
      if (v !== null && typeof v === 'object' && v.kind === 'list') return BigInt(v.items.length);
      throw new TinyError('type-error', `len of ${typeName(v ?? null)}`);
    });
    def('push', 2, ([list, v]) => {
      if (list === null || typeof list !== 'object' || list.kind !== 'list') {
        throw new TinyError('type-error', `push to ${typeName(list ?? null)}`);
      }
      list.items.push(v ?? null);
      return null;
    });
    def('type', 1, ([v]) => typeName(v ?? null));
    def('int', 1, ([v]) => {
      if (typeof v === 'bigint') return v;
      if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v));
      throw new TinyError('type-error', `int of ${typeName(v ?? null)}`);
    });
    def('float', 1, ([v]) => {
      if (typeof v === 'bigint') return Number(v);
      if (typeof v === 'number') return v;
      throw new TinyError('type-error', `float of ${typeName(v ?? null)}`);
    });
    this.globals = new Scope(builtins);
  }

  runProgram(body: readonly Stmt[]): void {
    for (const stmt of body) this.exec(stmt, this.globals);
  }

  // ---- calls ----

  private callFunction(initialCallee: Value, initialArgs: readonly Value[]): Value {
    let callee = initialCallee;
    let args = initialArgs;
    for (;;) {
      if (callee === null || typeof callee !== 'object' || callee.kind === 'list') {
        throw new TinyError('type-error', `cannot call ${typeName(callee)}`);
      }
      if (callee.kind === 'builtin') {
        if (callee.arity !== null && callee.arity !== args.length) {
          throw new TinyError('arity-error', `${callee.name} expects ${callee.arity} arguments, got ${args.length}`);
        }
        return callee.call(args);
      }
      if (callee.params.length !== args.length) {
        throw new TinyError('arity-error', `function expects ${callee.params.length} arguments, got ${args.length}`);
      }
      const scope = new Scope(callee.env);
      callee.params.forEach((p, i) => scope.declare(p, args[i] ?? null));
      let result: Value | TailCall;
      if (callee.body.kind === 'arrow') {
        result = this.eval(callee.body.expr, scope, true);
      } else {
        result = null;
        for (const stmt of callee.body.body) {
          const c = this.exec(stmt, scope);
          if (typeof c === 'object') {
            result = c.value;
            break;
          }
        }
      }
      if (!(result instanceof TailCall)) return result;
      callee = result.callee;
      args = result.args;
    }
  }

  // ---- statements ----

  private exec(stmt: Stmt, scope: Scope): Completion {
    switch (stmt.kind) {
      case 'let':
        scope.declare(stmt.name, this.value(stmt.init, scope));
        return 'normal';
      case 'fnDecl':
        scope.declare(stmt.name, { kind: 'closure', name: stmt.name, params: stmt.params, body: stmt.body, env: scope });
        return 'normal';
      case 'if': {
        if (truthy(this.value(stmt.cond, scope))) return this.execBlock(stmt.then, scope);
        if (stmt.otherwise === null) return 'normal';
        return stmt.otherwise.kind === 'block' ? this.execBlock(stmt.otherwise, scope) : this.exec(stmt.otherwise, scope);
      }
      case 'while':
        while (truthy(this.value(stmt.cond, scope))) {
          const c = this.execBlock(stmt.body, scope);
          if (c === 'break') break;
          if (typeof c === 'object') return c;
        }
        return 'normal';
      case 'return':
        return { value: stmt.value === null ? null : this.eval(stmt.value, scope, true) };
      case 'break':
        return 'break';
      case 'continue':
        return 'continue';
      case 'block':
        return this.execBlock(stmt, scope);
      case 'expr':
        this.value(stmt.expr, scope);
        return 'normal';
      default:
        return assertNever(stmt);
    }
  }

  private execBlock(block: Block, parent: Scope): Completion {
    const scope = new Scope(parent);
    for (const stmt of block.body) {
      const c = this.exec(stmt, scope);
      if (c !== 'normal') return c;
    }
    return 'normal';
  }

  // ---- expressions ----

  // Evaluates in non-tail position: always a finished value.
  private value(expr: Expr, scope: Scope): Value {
    const v = this.eval(expr, scope, false);
    if (v instanceof TailCall) throw new Error('unreachable: tail call in non-tail position');
    return v;
  }

  private eval(expr: Expr, scope: Scope, tail: boolean): Value | TailCall {
    switch (expr.kind) {
      case 'int':
        return BigInt(expr.value);
      case 'float':
        return Number(expr.value);
      case 'string':
        return expr.value;
      case 'bool':
        return expr.value;
      case 'nil':
        return null;
      case 'var':
        return scope.lookup(expr.name);
      case 'list':
        return { kind: 'list', items: expr.items.map((e) => this.value(e, scope)) };
      case 'lambda':
        return { kind: 'closure', name: null, params: expr.params, body: expr.body, env: scope };
      case 'unary': {
        const v = this.value(expr.operand, scope);
        if (expr.op === 'not') return !truthy(v);
        if (typeof v === 'bigint') return -v;
        if (typeof v === 'number') return -v;
        throw new TinyError('type-error', `cannot negate ${typeName(v)}`);
      }
      case 'binary': {
        const a = this.value(expr.left, scope);
        const b = this.value(expr.right, scope);
        const op = expr.op;
        if (op === '==') return valuesEqual(a, b);
        if (op === '!=') return !valuesEqual(a, b);
        if (op === '<' || op === '<=' || op === '>' || op === '>=') return compare(op, a, b);
        return arithmetic(op, a, b);
      }
      case 'logical': {
        const left = this.value(expr.left, scope);
        if (expr.op === 'and' ? !truthy(left) : truthy(left)) return left;
        return this.eval(expr.right, scope, tail);
      }
      case 'conditional':
        return this.eval(truthy(this.value(expr.cond, scope)) ? expr.then : expr.otherwise, scope, tail);
      case 'call': {
        const callee = this.value(expr.callee, scope);
        const args = expr.args.map((a) => this.value(a, scope));
        return tail ? new TailCall(callee, args) : this.callFunction(callee, args);
      }
      case 'index': {
        const target = this.value(expr.target, scope);
        const index = this.value(expr.index, scope);
        if (typeof target === 'string') return target.charAt(checkIndex(index, target.length));
        if (target !== null && typeof target === 'object' && target.kind === 'list') {
          return target.items[checkIndex(index, target.items.length)] ?? null;
        }
        throw new TinyError('type-error', `cannot index ${typeName(target)}`);
      }
      case 'assign': {
        const v = this.value(expr.value, scope);
        scope.assign(expr.name, v);
        return v;
      }
      case 'assignIndex': {
        const target = this.value(expr.target, scope);
        const index = this.value(expr.index, scope);
        const v = this.value(expr.value, scope);
        if (target === null || typeof target !== 'object' || target.kind !== 'list') {
          throw new TinyError('type-error', `cannot assign into ${typeName(target)}`);
        }
        target.items[checkIndex(index, target.items.length)] = v;
        return v;
      }
      default:
        return assertNever(expr);
    }
  }
}

// Parses and runs SOURCE. A ParseError becomes `parse-error`, a runtime failure becomes
// its error kind, and `output` keeps every line printed before it.
export function run(source: string): RunResult {
  let program;
  try {
    program = parse(source);
  } catch (e) {
    if (e instanceof ParseError) return { output: [], error: { kind: 'parse-error', message: e.message } };
    throw e;
  }
  const interpreter = new Interpreter();
  try {
    interpreter.runProgram(program.body);
    return { output: interpreter.output, error: null };
  } catch (e) {
    if (e instanceof TinyError) return { output: interpreter.output, error: { kind: e.kind, message: e.message } };
    throw e;
  }
}
