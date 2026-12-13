import { describe, expect, test } from 'bun:test';
import { CsvError, parseCsv } from '../src/csv.ts';

describe('RFC 4180', () => {
  test('quoted commas', () => expect(parseCsv('"a,b",c\n')).toEqual([['a,b', 'c']]));
  test('escaped quotes', () =>
    expect(parseCsv('name\n"Bob ""The Builder"" Smith"\n')).toEqual([['name'], ['Bob "The Builder" Smith']]));
  test('CRLF records', () => expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]));
  test('line breaks inside quotes', () =>
    expect(parseCsv('id,note\r\n1,"two\r\nlines"\r\n2,"x\ny"\n')).toEqual([['id', 'note'], ['1', 'two\r\nlines'], ['2', 'x\ny']]));
  test('empty quoted field', () => expect(parseCsv('"",a,""\n')).toEqual([['', 'a', '']]));
  test('empty fields', () => expect(parseCsv(',,\n')).toEqual([['', '', '']]));
  test('empty line in the middle', () => expect(parseCsv('a\n\nb\n')).toEqual([['a'], [''], ['b']]));
  test('only one trailing newline is dropped', () => expect(parseCsv('a\n\n')).toEqual([['a'], ['']]));
  test('no trimming', () => expect(parseCsv(' a , b \n')).toEqual([[' a ', ' b ']]));
  test('quote in the middle of an unquoted field is literal', () => expect(parseCsv('a"b,c\n')).toEqual([['a"b', 'c']]));
  test('lone CR is data', () => expect(parseCsv('a\rb,c')).toEqual([['a\rb', 'c']]));
  test('quoted field at end of input', () => expect(parseCsv('a,"b"')).toEqual([['a', 'b']]));
  test('only a newline', () => expect(parseCsv('\n')).toEqual([['']]));
});

describe('errors', () => {
  const lineOf = (text: string): number => {
    try {
      parseCsv(text);
    } catch (e) {
      expect(e).toBeInstanceOf(CsvError);
      return (e as CsvError).line;
    }
    throw new Error('expected a CsvError');
  };
  test('unclosed quote', () => expect(lineOf('a,b\n"c,d\n')).toBe(2));
  test('unclosed quote after a multi-line field', () => expect(lineOf('"x\ny",1\n"open\n')).toBe(3));
  test('text after closing quote', () => expect(lineOf('ok\nok\n"a"b,c\n')).toBe(3));
  test('the line counts CRLF and quoted line breaks', () => expect(lineOf('1\r\n"2\r\n2"\r\n"3"x\r\n')).toBe(4));
});
