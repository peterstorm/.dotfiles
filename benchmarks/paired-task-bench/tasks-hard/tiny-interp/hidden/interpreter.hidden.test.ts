import { describe, expect, test } from 'bun:test';
import { run } from '../src/interpreter.ts';

// Deep tail-call chains do real work (a million calls); give them room. The bound only
// guards against a hang: the reference runs each deep test in well under 5 s.
const DEEP = { timeout: 60_000 };

type Outcome = { output: readonly string[]; error: string | null };

const outcome = (source: string): Outcome => {
  const r = run(source);
  return { output: r.output, error: r.error === null ? null : r.error.kind };
};

const prints = (source: string, ...lines: string[]): void => {
  expect(outcome(source)).toEqual({ output: lines, error: null });
};

const fails = (source: string, kind: string, ...linesBefore: string[]): void => {
  expect(outcome(source)).toEqual({ output: linesBefore, error: kind });
};

describe('values and str', () => {
  test('ints are arbitrary precision', () => {
    prints('print(100000000000000000000 * 3);', '300000000000000000000');
    prints('print(9007199254740993 + 1);', '9007199254740994');
    prints('print(-12, 0, 007);', '-12 0 7');
  });
  test('float formatting', () => {
    prints('print(2.0, -3.0, 1.5, 0.1 + 0.2, 100.25);', '2.0 -3.0 1.5 0.30000000000000004 100.25');
    prints('print(1000000000000000000000.0, 0.0000001, 0.000001);', '1e+21 1e-7 0.000001');
    prints('print(1 + 1.0, 3 * 0.5, 2.5 - 0.5);', '2.0 1.5 2.0');
  });
  test('bools, nil, strings', () => {
    prints('print(true, false, nil, "hi there", "");', 'true false nil hi there ');
    prints('print("a\\tb\\\\c\\"d");', 'a\tb\\c"d');
  });
  test('lists', () => {
    prints('print([1, "a", [2.5, nil], true, []]);', '[1, "a", [2.5, nil], true, []]');
    prints('print(str(["x y"]), len(str(["q"])));', '["x y"] 5');
  });
  test('functions', () => {
    prints('fn add(a, b) { return a + b; } print(add, fn(x) => x, print, str);', '<fn add> <fn> <builtin print> <builtin str>');
    prints('let f = fn() { return 1; }; print(f, [f]);', '<fn> [<fn>]');
  });
  test('print with no arguments prints an empty line', () => {
    prints('print(); print("x");', '', 'x');
  });
  test('print returns nil', () => {
    prints('print(print("a"));', 'a', 'nil');
  });
  test('type', () => {
    prints(
      'print(type(1), type(1.0), type("s"), type(true), type(nil), type([]), type(fn() => 1), type(print), type(7 / 2), type(7 / 2.0));',
      'int float string bool nil list function function int float',
    );
  });
});

describe('arithmetic', () => {
  test('integer division truncates toward zero; remainder has the sign of the left operand', () => {
    prints('print(7 / 2, -7 / 2, 7 / -2, -7 / -2);', '3 -3 -3 3');
    prints('print(7 % 3, -7 % 3, 7 % -3, -7 % -3);', '1 -1 1 -1');
  });
  test('float division and remainder', () => {
    prints('print(7 / 2.0, 7.0 / 2, 5.5 % 2, -5.5 % 2);', '3.5 3.5 1.5 -1.5');
    prints('print(1 / 4.0);', '0.25');
  });
  test('division by zero', () => {
    fails('print(1 / 0);', 'division-by-zero');
    fails('print(1.0 / 0.0);', 'division-by-zero');
    fails('print(1 / 0.0);', 'division-by-zero');
    fails('print(5 % 0);', 'division-by-zero');
    fails('print(5.5 % 0);', 'division-by-zero');
  });
  test('string and list +', () => {
    prints('print("ab" + "cd");', 'abcd');
    prints('let a = [1]; let b = [2, 3]; let c = a + b; push(c, 4); print(a, b, c);', '[1] [2, 3] [1, 2, 3, 4]');
  });
  test('type errors', () => {
    fails('print("a" + 1);', 'type-error');
    fails('print(1 + "a");', 'type-error');
    fails('print("a" * 2);', 'type-error');
    fails('print(2 + true);', 'type-error');
    fails('print(nil - 1);', 'type-error');
    fails('print([1] + 1);', 'type-error');
    fails('print(-"x");', 'type-error');
    fails('print(-nil);', 'type-error');
    fails('print("6" / 2);', 'type-error');
  });
  test('unary minus', () => {
    prints('print(-5, -(2 - 9), -1.5, - -3);', '-5 7 -1.5 3');
  });
  test('operands are evaluated left then right before the check', () => {
    fails('print("a") + print("b");', 'type-error', 'a', 'b');
  });
});

describe('equality and comparison', () => {
  test('numbers compare by mathematical value', () => {
    prints('print(1 == 1.0, 2 != 2.0, 9007199254740993 == 9007199254740992.0, 9007199254740992 == 9007199254740992.0);', 'true false false true');
    prints('print(0.1 + 0.2 == 0.3, 0.5 + 0.25 == 0.75);', 'false true');
  });
  test('different types are unequal, never an error', () => {
    prints('print("1" == 1, nil == false, 0 == false, "" == nil, [] == nil, 1 != "1");', 'false false false false false true');
  });
  test('lists and functions by identity, strings by content', () => {
    prints('let a = [1]; let b = a; print(a == b, a == [1], [1] == [1], [] != []);', 'true false false true');
    prints('fn f() {} let g = f; let h1 = fn() => 1; let h2 = fn() => 1; print(f == g, h1 == h2, h1 == h1, print == print);', 'true false true true');
    prints('print("ab" == "a" + "b", "ab" != "ba");', 'true true');
  });
  test('ordering of numbers and strings', () => {
    prints('print(1 < 1.5, 2 <= 2.0, 3 > 2.5, 1 >= 2);', 'true true true false');
    prints('print(9007199254740993 > 9007199254740992.0, 9007199254740993 <= 9007199254740992.0);', 'true false');
    prints('print("apple" < "banana", "Z" < "a", "ab" < "abc", "b" >= "abc");', 'true true true true');
  });
  test('ordering anything else is a type error', () => {
    fails('print(1 < "2");', 'type-error');
    fails('print(nil < 1);', 'type-error');
    fails('print(true < false);', 'type-error');
    fails('print([1] < [2]);', 'type-error');
    fails('print(1 < 2 < 3);', 'type-error');
  });
});

describe('truthiness and logic', () => {
  test('only false and nil are falsy', () => {
    prints(
      'if 0 { print("0"); } if 0.0 { print("0.0"); } if "" { print("empty"); } if [] { print("list"); } if nil { print("nil"); } else { print("not nil"); } if false { print("f"); }',
      '0', '0.0', 'empty', 'list', 'not nil',
    );
    prints('print(not 0, not nil, not false, not "", not not 3);', 'false true true false true');
  });
  test('and / or return an operand', () => {
    prints('print(nil or "d", 0 and 5, false or nil, 1 or 2, nil and 1, "x" and "y");', 'd 5 nil 1 nil y');
  });
  test('and / or short-circuit', () => {
    prints('print(false and missing, 1 or missing, nil and missing());', 'false 1 nil');
    fails('print(true and missing);', 'name-error');
    prints('let n = 0; fn bump() { n = n + 1; return true; } let r = false and bump(); let s = true or bump(); let t = nil or bump(); print(n, r, s, t);', '1 false true true');
  });
  test('?: evaluates only the chosen branch', () => {
    prints('print(0 ? "yes" : missing, nil ? missing : "no", false ? 1 : true ? 2 : 3);', 'yes no 2');
  });
  test('else-if chains', () => {
    prints('fn c(n) { if n < 0 { return "neg"; } else if n == 0 { return "zero"; } else if n < 10 { return "small"; } else { return "big"; } } print(c(-1), c(0), c(5), c(50));', 'neg zero small big');
  });
});

describe('strings and lists', () => {
  test('string indexing and length', () => {
    prints('let s = "hello"; print(s[0], s[4], len(s), len(""));', 'h o 5 0');
    fails('print("ab"[2]);', 'index-error');
    fails('print("ab"[-1]);', 'index-error');
    fails('print("ab"[1.0]);', 'type-error');
    fails('print("ab"["0"]);', 'type-error');
  });
  test('strings are immutable', () => {
    fails('let s = "ab"; s[0] = "x";', 'type-error');
  });
  test('list read, write, push, len', () => {
    prints('let xs = [10, 20, 30]; xs[1] = xs[0] + xs[2]; push(xs, "z"); print(xs, len(xs), xs[3]);', '[10, 40, 30, "z"] 4 z');
    prints('let xs = [[1, 2], [3]]; xs[0][1] = 9; print(xs);', '[[1, 9], [3]]');
    prints('let xs = []; print(push(xs, 1), xs);', 'nil [1]');
  });
  test('index assignment is an expression with the assigned value', () => {
    prints('let xs = [0, 0]; let v = xs[1] = 7; print(v, xs);', '7 [0, 7]');
  });
  test('list index errors', () => {
    fails('let xs = [1, 2]; xs[2] = 3;', 'index-error');
    fails('let xs = [1, 2]; print(xs[-1]);', 'index-error');
    fails('print([1, 2][5]);', 'index-error');
    fails('print([1][0.0]);', 'type-error');
    fails('print(5[0]);', 'type-error');
    fails('print(nil[0]);', 'type-error');
    fails('let x = 5; x[0] = 1;', 'type-error');
  });
  test('index assignment evaluates target, index, value, then checks', () => {
    fails('nil[print("i")] = print("v");', 'type-error', 'i', 'v');
    fails('let xs = [1]; xs[print("i")] = print("v");', 'type-error', 'i', 'v');
  });
  test('lists are shared by reference', () => {
    prints('let a = [1]; let b = a; push(b, 2); b[0] = 5; print(a);', '[5, 2]');
    prints('fn add(xs) { push(xs, 3); } let a = [1, 2]; add(a); print(a);', '[1, 2, 3]');
  });
  test('len and push type errors', () => {
    fails('print(len(5));', 'type-error');
    fails('print(len(nil));', 'type-error');
    fails('push("ab", "c");', 'type-error');
  });
});

describe('builtins', () => {
  test('int and float conversions', () => {
    prints('print(int(3.9), int(-3.9), int(7), int(2.0), float(2), float(2.5), float(-7));', '3 -3 7 2 2.0 2.5 -7.0');
    prints('print(type(int(3.5)), type(float(3)));', 'int float');
    fails('print(int("5"));', 'type-error');
    fails('print(int(nil));', 'type-error');
    fails('print(float("1.5"));', 'type-error');
    fails('print(float(true));', 'type-error');
  });
  test('str returns a string', () => {
    prints('let s = str(12) + str(1.0) + str(nil) + str(true) + str([1, "b"]) + str("q"); print(s, len(s));', '121.0niltrue[1, "b"]q 21');
  });
  test('builtin arity', () => {
    fails('print(len());', 'arity-error');
    fails('print(len("a", "b"));', 'arity-error');
    fails('push([1]);', 'arity-error');
    fails('print(str(1, 2));', 'arity-error');
    fails('print(type());', 'arity-error');
  });
  test('builtins can be shadowed', () => {
    prints('let len = fn(x) => 42; print(len("abc"));', '42');
    prints('fn str(x) { return "S"; } print(str(1), type(str));', 'S function');
    fails('let print = 5; print("x");', 'type-error');
  });
});

describe('variables and scope', () => {
  test('undeclared names', () => {
    fails('print(x);', 'name-error');
    fails('x = 5;', 'name-error');
    fails('print("a"); x = print("b"); print("c");', 'name-error', 'a', 'b');
  });
  test('assignment is an expression and right-associative', () => {
    prints('let a = 0; let b = 0; let c = (a = 5) + 1; a = b = 7; print(a, b, c);', '7 7 6');
  });
  test('redeclaring in the same scope is a name error; shadowing is fine', () => {
    fails('let x = 1; let x = 2;', 'name-error');
    fails('fn f() {} fn f() {}', 'name-error');
    fails('let f = 1; fn f() {}', 'name-error');
    prints('let x = 1; { let x = 2; print(x); } print(x);', '2', '1');
    prints('let x = 1; if true { let x = "inner"; x = "changed"; print(x); } print(x);', 'changed', '1');
  });
  test('assignment without let changes the enclosing variable', () => {
    prints('let x = 1; { x = 2; { x = x + 1; } } print(x);', '3');
  });
  test('let evaluates its initialiser before declaring', () => {
    prints('let x = 10; { let x = x + 1; print(x); } print(x);', '11', '10');
    fails('let y = y;', 'name-error');
  });
  test('a block scope ends with the block', () => {
    fails('{ let inner = 1; } print(inner);', 'name-error');
    fails('if true { let t = 1; } print(t);', 'name-error');
  });
  test('function declarations are not hoisted', () => {
    fails('print("start"); f(); fn f() { print("f"); }', 'name-error', 'start');
  });
  test('a function can call one declared after it, once that has run', () => {
    prints('fn a() { return b() + 1; } fn b() { return 41; } print(a());', '42');
    fails('fn a() { return b(); } print(a()); fn b() { return 1; }', 'name-error');
  });
  test('parameters share the body scope; nested blocks may shadow them', () => {
    fails('fn f(x) { let x = 2; return x; } print(f(1));', 'name-error');
    prints('fn f(x) { { let x = 2; print(x); } return x; } print(f(1));', '2', '1');
    prints('fn f(x) { x = x * 10; return x; } let x = 3; print(f(x), x);', '30 3');
  });
  test('each call gets fresh parameters', () => {
    prints('fn fact(n) { if n <= 1 { return 1; } let r = n * fact(n - 1); return r; } print(fact(20), fact(25));', '2432902008176640000 15511210043330985984000000');
  });
});

describe('closures', () => {
  test('a counter keeps its own state', () => {
    prints(
      'fn counter() { let c = 0; return fn() { c = c + 1; return c; }; } let a = counter(); let b = counter(); a(); a(); print(a(), b(), a(), b());',
      '3 1 4 2',
    );
  });
  test('a closure sees assignments made after it was created', () => {
    prints('let x = 1; let f = fn() => x; x = 2; print(f()); x = "three"; print(f());', '2', 'three');
  });
  test('two closures share one variable', () => {
    prints(
      'fn pair() { let v = 0; let get = fn() => v; let set = fn(n) { v = n; }; return [get, set]; } let p = pair(); p[1](5); print(p[0]()); let q = pair(); print(q[0](), p[0]());',
      '5', '0 5',
    );
  });
  test('a closure assigning a captured variable changes it for the outside too', () => {
    prints('let total = 0; let add = fn(n) { total = total + n; }; add(3); add(4); print(total);', '7');
  });
  test('while bodies get a fresh scope per iteration; the loop variable is shared', () => {
    prints(
      'let fs = []; let i = 0; while i < 3 { let j = i; push(fs, fn() => j * 10 + i); i = i + 1; } print(fs[0](), fs[1](), fs[2]());',
      '3 13 23',
    );
  });
  test('closures capture parameters of the call that made them', () => {
    prints('fn adder(n) { return fn(x) => x + n; } let a2 = adder(2); let a10 = adder(10); print(a2(1), a10(1), a2(a10(0)));', '3 11 12');
  });
  test('closures can be returned and called immediately', () => {
    prints('fn k(a) { return fn(b) { return fn(c) => a * 100 + b * 10 + c; }; } print(k(1)(2)(3));', '123');
  });
  test('recursive lambda through its own let binding', () => {
    prints('let fib = fn(n) => n < 2 ? n : fib(n - 1) + fib(n - 2); print(fib(20));', '6765');
  });
});

describe('calls', () => {
  test('calling a non-function', () => {
    fails('let x = 5; x();', 'type-error');
    fails('print("a"); nil(1);', 'type-error', 'a');
    fails('"f"();', 'type-error');
  });
  test('arity is checked after the arguments are evaluated', () => {
    fails('fn f(a, b) { return a; } f(print("x"));', 'arity-error', 'x');
    fails('fn f() {} f(1);', 'arity-error');
    fails('let g = fn(a) => a; g();', 'arity-error');
  });
  test('the callee is evaluated before the arguments', () => {
    fails('missing(print("x"));', 'name-error');
    fails('5(print("x"));', 'type-error', 'x');
  });
  test('arguments are evaluated left to right', () => {
    prints('fn f(a, b, c) { return 0; } f(print("1"), print("2"), print("3"));', '1', '2', '3');
  });
  test('return values', () => {
    prints('fn a() {} fn b() { return; } fn c() { print("c"); } print(a(), b(), c());', 'c', 'nil nil nil');
    prints('fn f(n) { while true { while true { if n > 2 { return "deep"; } n = n + 1; } } } print(f(0));', 'deep');
  });
});

describe('loops', () => {
  test('while with break and continue', () => {
    prints(
      'let i = 0; let out = []; while true { i = i + 1; if i > 6 { break; } if i % 2 == 0 { continue; } push(out, i); } print(out, i);',
      '[1, 3, 5] 7',
    );
  });
  test('break and continue act on the innermost loop', () => {
    prints(
      'let i = 0; let s = ""; while i < 3 { let j = 0; while true { j = j + 1; if j == 2 { continue; } if j > 3 { break; } s = s + str(i) + str(j) + " "; } i = i + 1; } print(s);',
      '01 03 11 13 21 23 ',
    );
  });
  test('the condition is truthiness', () => {
    prints('let xs = [1, 2, nil, 4]; let i = 0; while xs[i] { i = i + 1; } print(i);', '2');
  });
});

describe('errors and output', () => {
  test('output before a runtime error is kept', () => {
    fails('print("a"); print("b"); print(1 / 0); print("c");', 'division-by-zero', 'a', 'b');
  });
  test('parse errors produce no output', () => {
    fails('print("a"); let = 5;', 'parse-error');
    fails('print("unterminated);', 'parse-error');
    fails('return 1;', 'parse-error');
    fails('fn f() { break; }', 'parse-error');
    fails('fn f(a, a) {}', 'parse-error');
  });
  test('an error inside a nested call stops everything', () => {
    fails('fn f() { print("in f"); return [][0]; } print("before"); print(f()); print("after");', 'index-error', 'before', 'in f');
  });
});

describe('proper tail calls', () => {
  test('self tail call through return, 1,000,000 deep', DEEP, () => {
    prints('fn loop(n, acc) { if n == 0 { return acc; } return loop(n - 1, acc + n); } print(loop(1000000, 0));', '500000500000');
  });
  test('tail call through ?: in a return', DEEP, () => {
    prints('fn count(n, acc) { return n == 0 ? acc : count(n - 1, acc + 1); } print(count(1000000, 0));', '1000000');
  });
  test('tail call as an arrow body', DEEP, () => {
    prints('let count = fn(n) => n == 0 ? "done" : count(n - 1); print(count(1000000));', 'done');
  });
  test('tail calls through and / or', DEEP, () => {
    prints('fn all(n) { return n == 0 or all(n - 1); } print(all(1000000));', 'true');
    prints('fn walk(n) { return n == 0 or (n > 0 and walk(n - 1)); } print(walk(1000000));', 'true');
    prints('fn none(n) { return n != 0 and none(n - 1); } print(none(1000000));', 'false');
  });
  test('mutual recursion', DEEP, () => {
    prints(
      'fn even(n) { if n == 0 { return true; } return odd(n - 1); } fn odd(n) { if n == 0 { return false; } return even(n - 1); } print(even(1000001), odd(1000001));',
      'false true',
    );
  });
  test('tail call from inside loops and blocks', DEEP, () => {
    prints(
      'fn f(n) { while true { { if n == 0 { return "ok"; } } let m = n - 1; return f(m); } } print(f(1000000));',
      'ok',
    );
  });
  test('arguments are evaluated in the caller\'s scope before the call', DEEP, () => {
    prints(
      'fn g(n, acc) { let m = n - 1; return n == 0 ? acc : g(m, acc + n * 2); } print(g(1000000, 0));',
      '1000001000000',
    );
  });
  test('continuation-passing: a chain of tail calls through closures', DEEP, () => {
    prints(
      'fn loop(n, k) { if n == 0 { return k(0); } return loop(n - 1, fn(x) => k(x + 1)); } print(loop(200000, fn(x) => x));',
      '200000',
    );
  });
  test('each tail call gets its own scope: closures made along the way keep theirs', () => {
    prints(
      'fn build(n, fs) { if n == 0 { return fs; } push(fs, fn() => n); return build(n - 1, fs); } let fs = build(3, []); print(fs[0](), fs[1](), fs[2]());',
      '3 2 1',
    );
    prints(
      'fn build(n, fs) { let here = n * 10; push(fs, fn() { here = here + 1; return here; }); return n == 0 ? fs : build(n - 1, fs); } let fs = build(2, []); print(fs[0](), fs[0](), fs[1](), fs[2]());',
      '21 22 11 1',
    );
  });
  test('a tail call to a builtin', () => {
    prints('fn f(s) { return len(s); } let g = fn(x) => str(x); print(f("abc"), g(1.0));', '3 1.0');
  });
  test('errors at the end of a deep tail chain', DEEP, () => {
    fails('fn f(n) { if n == 0 { return missing; } return f(n - 1); } print("go"); f(1000000);', 'name-error', 'go');
    fails('fn f(n) { if n == 0 { return f(1, 2); } return f(n - 1); } f(1000000);', 'arity-error');
    fails('fn f(n) { if n == 0 { return n(); } return f(n - 1); } f(1000000);', 'type-error');
  });
  test('printing along a deep tail chain', DEEP, () => {
    prints('fn f(n) { if n % 250000 == 0 { print(n); } return n == 0 ? nil : f(n - 1); } f(1000000);', '1000000', '750000', '500000', '250000', '0');
  });
  test('a tail call returns into a non-tail call correctly', DEEP, () => {
    prints(
      'fn loop(n, acc) { return n == 0 ? acc : loop(n - 1, acc + 1); } fn twice(n) { return loop(n, 0) + loop(n, 0); } print(twice(500000), 1 + loop(10, 0));',
      '1000000 11',
    );
  });
  test('tail-calling factorial stays exact', () => {
    prints('fn fact(n, acc) { return n <= 1 ? acc : fact(n - 1, acc * n); } print(fact(30, 1));', '265252859812191058636308480000000');
  });
  test('non-tail recursion 1,000 deep', () => {
    prints('fn s(n) { return n == 0 ? 0 : n + s(n - 1); } print(s(1000));', '500500');
    prints('fn depth(n) { if n == 0 { return []; } let xs = depth(n - 1); push(xs, n); return xs; } print(len(depth(1000)));', '1000');
  });
});
