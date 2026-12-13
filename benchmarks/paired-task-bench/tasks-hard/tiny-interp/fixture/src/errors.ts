// Errors of the Tiny language.

// Thrown by the lexer and the parser for source that is not a valid program.
export class ParseError extends Error {
  readonly line: number;
  readonly col: number;
  constructor(message: string, line: number, col: number) {
    super(`${message} at ${line}:${col}`);
    this.name = 'ParseError';
    this.line = line;
    this.col = col;
  }
}

// Every way a run can fail. `parse-error` is a program the parser rejects; the others
// arise while the program runs (see prompt.md for exactly when each is raised).
export type ErrorKind =
  | 'parse-error'
  | 'name-error'
  | 'type-error'
  | 'arity-error'
  | 'index-error'
  | 'division-by-zero';

// What `run` returns. `output` holds every line `print` produced, in order, including
// the lines printed before an error. `error` is null when the program ran to the end.
export type RunResult = Readonly<{
  output: readonly string[];
  error: Readonly<{ kind: ErrorKind; message: string }> | null;
}>;
