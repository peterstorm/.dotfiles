// Syntax tree of a Tiny program, as produced by parser.ts.
//
// The parser has already enforced, so the evaluator never sees:
// - `return` outside a function body;
// - `break` / `continue` outside a `while` body (a function body inside a loop does not
//   count as inside the loop);
// - a parameter list naming the same parameter twice;
// - an assignment whose target is not a variable or an index expression.
// Parentheses leave no node behind: `(a + b)` parses to the same Binary node as `a + b`.

export type Program = Readonly<{ body: readonly Stmt[] }>;

export type Stmt =
  // `let name = init;`
  | Readonly<{ kind: 'let'; name: string; init: Expr }>
  // `fn name(params) { body }` — declares `name` in the current scope.
  | Readonly<{ kind: 'fnDecl'; name: string; params: readonly string[]; body: Block }>
  // `if cond { ... } else if ... else { ... }`; `otherwise` is a Block, another If, or null.
  | Readonly<{ kind: 'if'; cond: Expr; then: Block; otherwise: Block | IfStmt | null }>
  | Readonly<{ kind: 'while'; cond: Expr; body: Block }>
  // `return;` has value null.
  | Readonly<{ kind: 'return'; value: Expr | null }>
  | Readonly<{ kind: 'break' }>
  | Readonly<{ kind: 'continue' }>
  | Block
  // `expr;`
  | Readonly<{ kind: 'expr'; expr: Expr }>;

export type Block = Readonly<{ kind: 'block'; body: readonly Stmt[] }>;
export type IfStmt = Extract<Stmt, { kind: 'if' }>;

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=';

export type Expr =
  // `value` is the literal's source text (`"42"`), so arbitrarily large ints are exact.
  | Readonly<{ kind: 'int'; value: string }>
  // `value` is the literal's source text (`"1.5"`).
  | Readonly<{ kind: 'float'; value: string }>
  | Readonly<{ kind: 'string'; value: string }>
  | Readonly<{ kind: 'bool'; value: boolean }>
  | Readonly<{ kind: 'nil' }>
  | Readonly<{ kind: 'var'; name: string }>
  | Readonly<{ kind: 'list'; items: readonly Expr[] }>
  // `fn(params) { body }` has a Block body; `fn(params) => expr` has an Expr body.
  | Readonly<{ kind: 'lambda'; params: readonly string[]; body: Block | Readonly<{ kind: 'arrow'; expr: Expr }> }>
  | Readonly<{ kind: 'unary'; op: '-' | 'not'; operand: Expr }>
  | Readonly<{ kind: 'binary'; op: BinaryOp; left: Expr; right: Expr }>
  // `and` / `or` (short-circuit; see prompt.md).
  | Readonly<{ kind: 'logical'; op: 'and' | 'or'; left: Expr; right: Expr }>
  // `cond ? then : otherwise`
  | Readonly<{ kind: 'conditional'; cond: Expr; then: Expr; otherwise: Expr }>
  | Readonly<{ kind: 'call'; callee: Expr; args: readonly Expr[] }>
  | Readonly<{ kind: 'index'; target: Expr; index: Expr }>
  // `name = value`
  | Readonly<{ kind: 'assign'; name: string; value: Expr }>
  // `target[index] = value`
  | Readonly<{ kind: 'assignIndex'; target: Expr; index: Expr; value: Expr }>;
