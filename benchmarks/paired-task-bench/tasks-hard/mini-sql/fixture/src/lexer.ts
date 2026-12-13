// SQL lexer. Produces tokens for parser.ts; throws SqlError('parse-error').
//
// - Whitespace separates tokens; `--` starts a comment to end of line.
// - NUMBER: digits, optionally `.` and more digits (`3`, `2.50`). No sign (a leading `-`
//   is the unary minus operator), no exponent.
// - STRING: single-quoted; `''` inside stands for one `'`. No other escapes.
// - IDENT: [A-Za-z_][A-Za-z0-9_]*, case-sensitive, unless it is a keyword.
// - KEYWORD: the words in KEYWORDS, in any letter case; `text` holds the upper-case form.
// - PUNCT: ( ) , . * + - / % || = <> != < <= > >= ;
import { SqlError } from './errors.ts';

export type TokenKind = 'number' | 'string' | 'ident' | 'keyword' | 'punct' | 'eof';

export type Token = Readonly<{ kind: TokenKind; text: string; pos: number }>;

export const KEYWORDS: ReadonlySet<string> = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'HAVING', 'ORDER', 'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST',
  'LIMIT', 'OFFSET', 'AS', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'BETWEEN', 'LIKE', 'TRUE', 'FALSE',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'DISTINCT',
]);

// Longest first.
const PUNCTUATION: readonly string[] = ['||', '<>', '!=', '<=', '>=', '(', ')', ',', '.', '*', '+', '-', '/', '%', '=', '<', '>', ';'];

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isIdentStart = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentPart = (c: string): boolean => isIdentStart(c) || isDigit(c);

export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql.charAt(i);
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (c === '-' && sql.charAt(i + 1) === '-') {
      while (i < sql.length && sql.charAt(i) !== '\n') i++;
      continue;
    }
    const start = i;
    if (isDigit(c)) {
      while (isDigit(sql.charAt(i))) i++;
      if (sql.charAt(i) === '.' && isDigit(sql.charAt(i + 1))) {
        i++;
        while (isDigit(sql.charAt(i))) i++;
      }
      if (isIdentStart(sql.charAt(i))) throw new SqlError('parse-error', `malformed number at ${start}`);
      tokens.push({ kind: 'number', text: sql.slice(start, i), pos: start });
      continue;
    }
    if (isIdentStart(c)) {
      while (isIdentPart(sql.charAt(i))) i++;
      const word = sql.slice(start, i);
      const upper = word.toUpperCase();
      tokens.push(KEYWORDS.has(upper) ? { kind: 'keyword', text: upper, pos: start } : { kind: 'ident', text: word, pos: start });
      continue;
    }
    if (c === "'") {
      let value = '';
      i++;
      for (;;) {
        if (i >= sql.length) throw new SqlError('parse-error', `unterminated string at ${start}`);
        const d = sql.charAt(i);
        if (d === "'") {
          if (sql.charAt(i + 1) === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += d;
        i++;
      }
      tokens.push({ kind: 'string', text: value, pos: start });
      continue;
    }
    const punct = PUNCTUATION.find((p) => sql.startsWith(p, i));
    if (punct === undefined) throw new SqlError('parse-error', `unexpected character '${c}' at ${start}`);
    i += punct.length;
    tokens.push({ kind: 'punct', text: punct === '!=' ? '<>' : punct, pos: start });
  }
  tokens.push({ kind: 'eof', text: '', pos: sql.length });
  return tokens;
}
