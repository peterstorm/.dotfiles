export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export class PointerError extends Error {
  constructor(
    readonly kind: 'malformed' | 'missing',
    message: string,
  ) {
    super(message);
    this.name = 'PointerError';
  }
}

export function get(doc: Json, pointer: string): Json | undefined {
  throw new Error('not implemented');
}

export function set(doc: Json, pointer: string, value: Json): Json {
  throw new Error('not implemented');
}
