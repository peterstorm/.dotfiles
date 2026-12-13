Implement `run(source)` in `src/interpreter.ts`: an interpreter for Tiny, a small dynamically typed language. The lexer (`src/lexer.ts`), the parser (`src/parser.ts`, whose header comment is the grammar) and the syntax tree (`src/ast.ts`) are done and correct; do not change them. `src/errors.ts` defines `ErrorKind` and `RunResult`. No external packages.

`run(source)` returns a `RunResult`: `output` is every line printed, in order; `error` is `null` when the program ran to the end, otherwise `{ kind, message }` (the message text is free; only `kind` is checked). When the parser throws `ParseError`, the result is `{ output: [], error: { kind: "parse-error", … } }`. When a runtime error occurs, execution stops there and `output` keeps the lines printed before it.

## Values

`int` (arbitrary precision: `100000000000000000000 * 3` is exact), `float` (IEEE double), `string`, `bool`, `nil`, `list` (mutable, shared by reference) and `function` (closures and builtins). An INT literal is an int, a FLOAT literal is a float.

**Truthiness:** only `false` and `nil` are falsy. `0`, `0.0`, `""` and `[]` are truthy.

## Operators

Binary operands are evaluated left, then right, before any check.

- `+`: int + int is int; a float with an int or float is float; string + string concatenates; list + list is a **new** list with the left's elements, then the right's. Anything else is `type-error`.
- `-`, `*`: numbers only (int op int is int, otherwise float), else `type-error`.
- `/`: int / int is int, truncated toward zero (`-7 / 2` is `-3`); with a float operand it is float division. `%`: int % int has the sign of the left operand (`-7 % 3` is `-1`, `7 % -3` is `1`); with a float operand it is JavaScript's `%` on the two doubles. For both, a zero right operand (`0` or `0.0`) is `division-by-zero`; non-numbers are `type-error`.
- Unary `-`: int or float, else `type-error`. `not x`: `true` if x is falsy, else `false`.
- `==` / `!=`: never an error. Two numbers are equal when they are mathematically equal (`1 == 1.0` is true; `9007199254740993 == 9007199254740992.0` is false). Strings by content; bools and nil by value; lists and functions by identity (`[1] == [1]` is false). Values of different types (other than int/float) are unequal.
- `<`, `<=`, `>`, `>=`: two numbers (exact mathematical comparison, mixing int and float allowed), or two strings (JavaScript string order). Anything else, bools included, is `type-error`.
- `a and b`: evaluate `a`; if falsy the result is `a` (and `b` is not evaluated), else the result is `b`. `a or b`: evaluate `a`; if truthy the result is `a`, else `b`. The result is the operand's value, not converted to a bool (`nil or "d"` is `"d"`, `0 and 5` is `5`).
- `c ? x : y`: evaluates `c`, then only the chosen branch (by truthiness).
- Indexing `s[i]` / `xs[i]`: `i` must be an int (a float such as `1.0` is `type-error`), `0 <= i < len`, else `index-error` (negative indexes are errors). A string index yields a one-character string (UTF-16 code unit). Indexing anything other than a string or list is `type-error`.
- `xs[i] = v`: evaluates `xs`, then `i`, then `v`, then checks. The target must be a list (a string is `type-error`: strings are immutable); `i` follows the index rules above (an assignment cannot append). The expression's value is `v`.
- `name = v`: evaluates `v`, then assigns it to the nearest enclosing scope that declares `name`; `name-error` if none does. The expression's value is `v`.

## Scope and functions

- The program's top level is the global scope. Builtins live in a scope enclosing the global scope, so a program may declare its own `print` and so on, shadowing them.
- Every `{ … }` block creates a new scope each time it runs (except a function's body block, see below): the body of an `if`, an `else` and a bare block create one per execution, and a `while` body creates a fresh one on **each iteration**.
- `let x = e;` evaluates `e` first, then declares `x` in the current scope. So `let x = x + 1;` in an inner scope reads the outer `x`. Declaring a name that the **same** scope already declares is `name-error`; shadowing a name from an enclosing scope is fine.
- `fn name(params) { … }` is exactly `let name = <that function>;` at that point: it is not hoisted, and calling `name` before the declaration has run is `name-error`.
- Reading a name no enclosing scope declares (yet) is `name-error`. Names are looked up when the expression runs, so a function body can call a function declared after it, as long as that declaration has run by the time of the call (mutual recursion works).
- Functions are closures: they capture the scope they were created in, **the variables themselves, not copies of their values**. An assignment made after the closure was created, by anyone, is visible to it, and an assignment made inside it is visible outside.
- A call evaluates the callee, then the arguments left to right, then checks: a callee that is not a function is `type-error`; a wrong argument count is `arity-error`. Each call creates a new scope, enclosed by the function's captured scope, holding the parameters. A block body's top-level statements run **in that same scope** (so `let` of a parameter's name directly in the body is `name-error`; inside a nested block it is fine).
- `return e;` returns `e`; `return;` returns `nil`; a body that ends without `return` returns `nil`. An arrow function `fn(x) => e` returns `e`. `return` from inside `while` loops and blocks leaves the whole function.
- `while c { … }` repeats while `c` is truthy. `break` leaves the innermost loop; `continue` goes to its next condition check.
- An `if`/`else if`/`else` chain picks by truthiness.

## Proper tail calls

A call in **tail position** must not consume host stack: a program can make an unbounded chain of tail calls (the tests make chains 1,000,000 deep), between any functions — self-recursion, mutual recursion, closures passed as arguments. A call is in tail position when it is:

1. the expression of a `return` statement, or the body expression of an arrow function `fn(…) => …`;
2. the chosen branch of a `?:` that is itself in tail position;
3. the right operand of `and` / `or` that is itself in tail position.

Parentheses do not matter. A call anywhere else (an operand of `+`, an argument, a `let` initialiser, an expression statement) is a normal call. Normal (non-tail) recursion must work at least 1,000 calls deep; deeper non-tail recursion is not tested.

## Builtins

Each takes exactly the arguments shown (`arity-error` otherwise), except `print`, which takes any number.

- `print(a, b, …)`: one output line: each argument converted as the builtin `str` below converts it (a program that shadows the name `str` does not change this), joined by a single space (no arguments: an empty line). Returns `nil`.
- `str(x)`: int in decimal (`-12`). float: JavaScript's `String(x)`, with `.0` appended when that text is only digits and an optional leading `-` (`2.0`, `-3.0`, `1.5`, `0.30000000000000004`, `1e+21`, `1e-7`). A string is itself. `true` / `false` / `nil`. A list is `[` + its elements joined by `, ` + `]`, where an element that is a string is written in double quotes (its content as is, no escaping) and every other element as `str` writes it (`[1, "a", [2.5, nil], true]`). A function declared with `fn name(…)` is `<fn name>`, a function made by a `fn(…)` expression is `<fn>` (even when stored with `let`), a builtin is `<builtin print>` (its name). A list that contains itself is not tested.
- `len(x)`: length of a string (UTF-16 code units) or list, as an int; otherwise `type-error`.
- `push(xs, v)`: appends `v` to the list `xs` (in place); returns `nil`; `type-error` if `xs` is not a list.
- `type(x)`: `"int"`, `"float"`, `"string"`, `"bool"`, `"nil"`, `"list"` or `"function"` (builtins too).
- `int(x)`: an int is itself; a finite float truncates toward zero (`int(-3.9)` is `-3`); anything else (strings included) is `type-error`.
- `float(x)`: int or float to float; anything else is `type-error`.

Write your own tests (e.g. `src/interpreter.test.ts`) and run them with `bun test`.
