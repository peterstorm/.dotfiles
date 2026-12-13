export class CsvError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`line ${line}: ${message}`);
    this.name = 'CsvError';
  }
}

// parseCsv: the records of a CSV document, each an array of field strings.
export function parseCsv(text: string): string[][] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => line.split(',').map((field) => field.replace(/"/g, '')));
}
