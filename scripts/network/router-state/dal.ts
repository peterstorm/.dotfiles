// The router seam: one port (Dal) over Zyxel's DAL web API, two adapters for its two login transports.
//
//   plain  NR5111 (3Bredband): JSON login, JSON bodies, session cookie + CSRFToken header.
//   opal   EX3600-T0 (FreeBritney): RSA-wrapped AES-256-CBC login, every body AES-encrypted with that key
//          (the transport of the former scripts/network/zyxel-radio.ts, unchanged).
//
// Both: writes go to /cgi-bin/DAL?oid=<oid>&sessionkey=<sk> with the verb the page uses (PUT modifies, POST adds,
// DELETE removes with the row's Index as a query parameter and no body). The session key can rotate on a write,
// so each adapter carries forward a key the reply returns.
import {
  constants,
  type KeyObject,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';
import { type Json, type Transport, assertNever, isRecord } from './core.ts';

export type Dal = Readonly<{
  get: (oid: string) => Promise<Json>;
  write: (verb: 'PUT' | 'POST', oid: string, obj: Json) => Promise<Json>;
  remove: (oid: string, index: number) => Promise<Json>;
  /** A raw GET of any path, for reading the router's own UI code. */
  fetchPath: (path: string) => Promise<string>;
}>;

export type Login = Readonly<{ host: string; user: string; password: string }>;

const parseRecord = (text: string): Json => {
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw)) throw new Error(`expected a JSON object, got: ${text.slice(0, 120)}`);
  return raw;
};

/** One HTTP client per session: the cookie it holds is the session. */
const httpClient = (host: string) => {
  let cookie = '';
  return async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: string, extra: Record<string, string> = {}): Promise<string> => {
    const headers: Record<string, string> = { 'If-Modified-Since': 'Thu, 01 Jun 1970 00:00:00 GMT', ...extra };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${host}${url}`, { method, headers, body, signal: AbortSignal.timeout(20_000) });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0] ?? cookie;
    return await res.text();
  };
};

const sessionKeyOf = (reply: Json, previous: string): string =>
  typeof reply.sessionkey === 'string' && reply.sessionkey !== '' ? reply.sessionkey : previous;

const loginFields = (user: string, password: string) => ({
  Input_Account: user,
  Input_Passwd: Buffer.from(password, 'utf8').toString('base64'),
  currLang: 'en',
  SHA512_password: false,
});

// ---------------------------------------------------------------- plain (NR5111) ----------------------------

const plainSession = async ({ host, user, password }: Login): Promise<Dal> => {
  const request = httpClient(host);
  const reply = parseRecord(
    await request('POST', '/UserLogin', JSON.stringify({ ...loginFields(user, password), RememberPassword: 0 }), {
      'Content-Type': 'application/json',
    }),
  );
  let key = sessionKeyOf(reply, '');
  if (key === '') throw new Error(`login failed: ${String(reply.result ?? 'no session key')}`);
  const headers = (): Record<string, string> => ({ 'Content-Type': 'application/json', CSRFToken: key, Origin: host, Referer: `${host}/` });
  const carry = (text: string): Json => {
    const r = parseRecord(text);
    key = sessionKeyOf(r, key);
    return r;
  };
  return {
    get: async (oid) => parseRecord(await request('GET', `/cgi-bin/DAL?oid=${oid}`, undefined, { CSRFToken: key })),
    write: async (verb, oid, obj) => carry(await request(verb, `/cgi-bin/DAL?oid=${oid}&sessionkey=${key}`, JSON.stringify(obj), headers())),
    remove: async (oid, index) => carry(await request('DELETE', `/cgi-bin/DAL?oid=${oid}&Index=${index}&sessionkey=${key}`, undefined, headers())),
    fetchPath: (path) => request('GET', path),
  };
};

// ---------------------------------------------------------------- opal (EX3600-T0) -------------------------

const aesEncrypt = (plain: string, key: Buffer, iv32: Buffer): string => {
  const cipher = createCipheriv('aes-256-cbc', key, iv32.subarray(0, 16));
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
};
const stripPkcs7 = (raw: Buffer): Buffer => {
  const padLen = raw[raw.length - 1] ?? 0;
  if (padLen < 1 || padLen > 16) return raw;
  return raw.subarray(raw.length - padLen).every((b) => b === padLen) ? raw.subarray(0, raw.length - padLen) : raw;
};
const decryptResponse = (text: string, key: Buffer): Json => {
  const obj = parseRecord(text);
  if (typeof obj.content !== 'string' || typeof obj.iv !== 'string') return obj;
  const decipher = createDecipheriv('aes-256-cbc', key, Buffer.from(obj.iv, 'base64').subarray(0, 16));
  const raw = Buffer.concat([decipher.update(Buffer.from(obj.content, 'base64')), decipher.final()]);
  return parseRecord(stripPkcs7(raw).toString('utf8'));
};
const encryptedBody = (obj: Json, key: Buffer): string => {
  const iv32 = randomBytes(32);
  return JSON.stringify({ content: aesEncrypt(JSON.stringify(obj), key, iv32), iv: iv32.toString('base64') });
};
const opalLoginBody = (pub: KeyObject, key: Buffer, user: string, password: string): string => {
  const iv32 = randomBytes(32);
  return JSON.stringify({
    content: aesEncrypt(JSON.stringify({ ...loginFields(user, password), RememberPassword: '' }), key, iv32),
    key: publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(key.toString('base64'), 'utf8')).toString('base64'),
    iv: iv32.toString('base64'),
  });
};

const opalSession = async ({ host, user, password }: Login): Promise<Dal> => {
  const request = httpClient(host);
  const form = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Origin: host, Referer: `${host}/` };
  await request('GET', '/GetInfoNoLogin');
  const pem = parseRecord(await request('GET', '/getRSAPublickKey')).RSAPublicKey;
  if (typeof pem !== 'string' || pem === '' || pem === 'None') throw new Error('the router sent no RSA public key (not an OPAL-encrypted router?)');
  const aesKey = randomBytes(32);
  const text = await request('POST', '/UserLogin', opalLoginBody(createPublicKey(pem), aesKey, user, password), {
    ...form,
    'X-Requested-With': 'XMLHttpRequest',
  });
  let reply: Json;
  try {
    reply = decryptResponse(text, aesKey);
  } catch {
    reply = parseRecord(text);
  }
  let key = sessionKeyOf(reply, '');
  if (key === '') throw new Error(`login failed: ${String(reply.result ?? 'no session key')}`);
  const carry = (t: string): Json => {
    const r = decryptResponse(t, aesKey);
    key = sessionKeyOf(r, key);
    return r;
  };
  return {
    get: async (oid) => decryptResponse(await request('GET', `/cgi-bin/DAL?oid=${oid}`), aesKey),
    write: async (verb, oid, obj) =>
      carry(await request(verb, `/cgi-bin/DAL?oid=${oid}&sessionkey=${key}`, encryptedBody(obj, aesKey), { ...form, CSRFToken: key })),
    remove: async (oid, index) =>
      carry(await request('DELETE', `/cgi-bin/DAL?oid=${oid}&Index=${index}&sessionkey=${key}`, undefined, { ...form, CSRFToken: key })),
    fetchPath: (path) => request('GET', path),
  };
};

/** Log in and return a session for the router's transport. */
export const connect = (transport: Transport, login: Login): Promise<Dal> => {
  switch (transport) {
    case 'plain':
      return plainSession(login);
    case 'opal':
      return opalSession(login);
    default:
      return assertNever(transport);
  }
};

/** Does anything answer at the host? Used to find which router this machine is behind. */
export const reachable = async (host: string): Promise<boolean> => {
  try {
    await fetch(`${host}/GetInfoNoLogin`, { signal: AbortSignal.timeout(4_000) });
    return true;
  } catch {
    return false;
  }
};

/** The model the router names itself, when its firmware says (the NR5111 does, without login). */
export const reportedModel = async (host: string): Promise<string | undefined> => {
  try {
    const res = await fetch(`${host}/getBasicInformation`, { signal: AbortSignal.timeout(6_000) });
    const r: unknown = JSON.parse(await res.text());
    return isRecord(r) && typeof r.ModelName === 'string' ? r.ModelName : undefined;
  } catch {
    return undefined;
  }
};
