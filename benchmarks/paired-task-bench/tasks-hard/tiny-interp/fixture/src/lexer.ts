// Lexer for Tiny. Turns source text into tokens; the parser (parser.ts) consumes them.
//
// Lexical rules:
// - Whitespace (space, tab, \r, \n) separates tokens. `//` starts a comment to end of line.
// - INT: one or more decimal digits (`0`, `42`, `007` are all ints; leading zeros allowed).
// - FLOAT: digits `.` digits (`1.5`, `0.25`, `10.0`). There is no exponent syntax and no
//   `.5` or `5.` form.
// - STRING: double-quoted. Escapes: \n \t \" \\ . Any other escape, or a newline or end of
//   input before the closing quote, is a ParseError.
// - IDENT: [A-Za-z_][A-Za-z0-9_]* that is not a keyword.
// - Keywords: let fn return if else while break continue true false nil and or not
// - Punctuation/operators: + - * / % == != < <= > >= = => ( ) { } [ ] , ; ? :
import { ParseError } from './errors.ts';

export type TokenKind =
  | 'int'
  | 'float'
  | 'string'
  | 'ident'
  | 'keyword'
  | 'punct'
  | 'eof';

export type Token = Readonly<{
  kind: TokenKind;
  // For int/float: the literal text. For string: the decoded contents. For ident,
  // keyword and punct: the text itself. For eof: ''.
  text: string;
  line: number;
  col: number;
}>;

export const KEYWORDS: ReadonlySet<string> = new Set([
  'let', 'fn', 'return', 'if', 'else', 'while', 'break', 'continue',
  'true', 'false', 'nil', 'and', 'or', 'not',
]);

// Longest first, so `==` wins over `=` and `=>` over `=`.
const PUNCTUATION: readonly string[] = [
  '==', '!=', '<=', '>=', '=>',
  '+', '-', '*', '/', '%', '<', '>', '=', '(', ')', '{', '}', '[', ']', ',', ';', '?', ':',
];

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isIdentStart = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentPart = (c: string): boolean => isIdentStart(c) || isDigit(c);

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (n: number): void => {
    for (let k = 0; k < n; k++) {
      if (source[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  while (i < source.length) {
    const c = source.charAt(i);
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      advance(1);
      continue;
    }
    if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') advance(1);
      continue;
    }
    const startLine = line;
    const startCol = col;

    if (isDigit(c)) {
      let j = i;
      while (j < source.length && isDigit(source.charAt(j))) j++;
      let kind: TokenKind = 'int';
      if (source[j] === '.' && j + 1 < source.length && isDigit(source.charAt(j + 1))) {
        kind = 'float';
        j++;
        while (j < source.length && isDigit(source.charAt(j))) j++;
      }
      const text = source.slice(i, j);
      if (j < source.length && isIdentStart(source.charAt(j))) {
        throw new ParseError(`malformed number '${text}${source[j]}'`, startLine, startCol);
      }
      advance(j - i);
      tokens.push({ kind, text, line: startLine, col: startCol });
      continue;
    }

    if (isIdentStart(c)) {
      let j = i;
      while (j < source.length && isIdentPart(source.charAt(j))) j++;
      const text = source.slice(i, j);
      advance(j - i);
      tokens.push({ kind: KEYWORDS.has(text) ? 'keyword' : 'ident', text, line: startLine, col: startCol });
      continue;
    }

    if (c === '"') {
      advance(1);
      let value = '';
      for (;;) {
        if (i >= source.length || source[i] === '\n') {
          throw new ParseError('unterminated string', startLine, startCol);
        }
        const d = source.charAt(i);
        if (d === '"') {
          advance(1);
          break;
        }
        if (d === '\\') {
          const e = source[i + 1];
          const decoded = e === 'n' ? '\n' : e === 't' ? '\t' : e === '"' ? '"' : e === '\\' ? '\\' : undefined;
          if (decoded === undefined) throw new ParseError(`bad escape '\\${e ?? ''}'`, line, col);
          value += decoded;
          advance(2);
          continue;
        }
        value += d;
        advance(1);
      }
      tokens.push({ kind: 'string', text: value, line: startLine, col: startCol });
      continue;
    }

    const punct = PUNCTUATION.find((p) => source.startsWith(p, i));
    if (punct !== undefined) {
      advance(punct.length);
      tokens.push({ kind: 'punct', text: punct, line: startLine, col: startCol });
      continue;
    }

    throw new ParseError(`unexpected character '${c}'`, startLine, startCol);
  }
  tokens.push({ kind: 'eof', text: '', line, col });
  return tokens;
}
