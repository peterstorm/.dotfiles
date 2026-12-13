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

const tokens = (pointer: string): string[] => {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) throw new PointerError('malformed', `pointer must start with /: ${pointer}`);
  return pointer
    .slice(1)
    .split('/')
    .map((t) => {
      if (/~(?![01])/.test(t)) throw new PointerError('malformed', `bad escape in ${t}`);
      return t.replace(/~1/g, '/').replace(/~0/g, '~');
    });
};

const INDEX = /^(0|[1-9]\d*)$/;
const isObject = (x: Json | undefined): x is { [key: string]: Json } => typeof x === 'object' && x !== null && !Array.isArray(x);

const child = (node: Json | undefined, token: string): Json | undefined => {
  if (Array.isArray(node)) return INDEX.test(token) && Number(token) < node.length ? node[Number(token)] : undefined;
  if (isObject(node)) return Object.hasOwn(node, token) ? node[token] : undefined;
  return undefined;
};

export function get(doc: Json, pointer: string): Json | undefined {
  let node: Json | undefined = doc;
  for (const token of tokens(pointer)) node = child(node, token);
  return node;
}

const place = (node: Json, path: readonly string[], value: Json): Json => {
  const [token, ...rest] = path;
  if (token === undefined) return value;
  if (Array.isArray(node)) {
    if (token === '-' && rest.length === 0) return [...node, value];
    if (!INDEX.test(token) || Number(token) >= node.length) throw new PointerError('missing', `no index ${token}`);
    const i = Number(token);
    const copy = [...node];
    copy[i] = place(node[i]!, rest, value);
    return copy;
  }
  if (isObject(node)) {
    if (rest.length > 0 && !Object.hasOwn(node, token)) throw new PointerError('missing', `no property ${token}`);
    return { ...node, [token]: rest.length === 0 ? value : place(node[token]!, rest, value) };
  }
  throw new PointerError('missing', `cannot descend into a ${node === null ? 'null' : typeof node}`);
};

export function set(doc: Json, pointer: string, value: Json): Json {
  return place(doc, tokens(pointer), value);
}
