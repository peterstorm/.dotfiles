// Data the engine reads and returns.

// A SQL value: a number (one numeric type, JavaScript doubles), a string, a boolean, or
// NULL (null).
export type Value = number | string | boolean | null;

// A table: its column names in order, and its rows, each with one value per column.
export type Table = Readonly<{
  columns: readonly string[];
  rows: readonly (readonly Value[])[];
}>;

// Tables by name. Table and column names are matched exactly (case-sensitive).
export type Database = Readonly<Record<string, Table>>;

// A query's result: the output column names in order (names may repeat) and the rows.
export type QueryResult = Readonly<{
  columns: string[];
  rows: Value[][];
}>;
