// Every failure of `query` is a SqlError; `kind` says which (prompt.md says when each
// one is raised).
export type SqlErrorKind =
  | 'parse-error'
  | 'unknown-table'
  | 'unknown-column'
  | 'invalid-aggregate'
  | 'invalid-order-by'
  | 'ungrouped-column'
  | 'type-error'
  | 'division-by-zero';

export class SqlError extends Error {
  readonly kind: SqlErrorKind;
  constructor(kind: SqlErrorKind, message: string) {
    super(message);
    this.name = 'SqlError';
    this.kind = kind;
  }
}
