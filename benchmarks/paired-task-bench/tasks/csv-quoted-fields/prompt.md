Bug report from a user of `src/csv.ts`:

> Importing our customer export breaks. Rows get split in the wrong places whenever a field
> contains a comma or a line break, and names like `Bob "The Builder" Smith` come out with the
> quotes mangled. The export is standard RFC 4180 CSV from a Windows tool.

Fix `parseCsv` so it handles RFC 4180 CSV correctly. Keep its signature. In particular:

- A field may be wrapped in double quotes; inside quotes, commas, `\n` and `\r\n` are part of the field, and `""` is one literal `"`.
- Records end with `\n` or `\r\n`. A single trailing line ending at the end of the input does not make an extra empty record.
- An empty input is zero records. An empty line in the middle is one record with one empty field, and so is an input of only `\n`.
- Unquoted fields are kept exactly as written (no trimming). A `"` that is not the first character of a field is an ordinary character.
- A quote that is never closed, or a closing quote followed by anything other than a comma, line ending or the end of input, is an error: `parseCsv` throws a `CsvError` (already defined) whose `line` is the 1-based line where the bad record starts.

The existing tests in `src/csv.test.ts` must keep passing. Run them with `bun test`.
