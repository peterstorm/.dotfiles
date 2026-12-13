// The Tiny interpreter. prompt.md specifies the language's runtime semantics; the grammar
// and the syntax tree are in parser.ts and ast.ts.
import type { RunResult } from './errors.ts';

// Parses and runs SOURCE. A ParseError becomes `parse-error`, a runtime failure becomes
// its error kind, and `output` keeps every line printed before it.
export function run(source: string): RunResult {
  throw new Error('not implemented');
}
