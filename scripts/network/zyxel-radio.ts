// Change the 5 GHz radio (channel, bandwidth) of the Zyxel EX3600-T0 through its encrypted OPAL DAL API,
// the same way the router's own Wireless > General page does: one PUT of the main SSID's COMPLETE object
// (every value taken from the router's current object), with only the radio fields changed.
//
// modes:  selftest                    offline checks of the pure core; touches nothing
//         show                        login, print the safe radio fields of the main SSIDs
//         dry <channel> <bandwidth>   login, build the payload, print it with secrets masked; writes nothing
//         set <channel> <bandwidth>   snapshot the current object to RAM, PUT, wait for the radio, verify
//         restore                     put the radio back as the last snapshot had it (Auto channel included)
// The router password comes from the file in ZYXEL_PASS_FILE, never argv. Imperative shell around a pure core.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import {
  constants,
  type KeyObject,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

type Json = Record<string, unknown>;
type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
const assertNever = (x: never): never => {
  throw new Error(`unreachable: ${JSON.stringify(x)}`);
};

const isRecord = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);

// ---------------------------------------------------------------- pure core: no I/O, no clock --------

type RadioChange = Readonly<{ channel: string; bandwidth: string; extcha: string }>;

type PayloadError =
  | { kind: 'not-the-5ghz-main-ssid'; index: unknown; band: unknown; mainSsid: unknown }
  | { kind: 'unsupported-security-mode'; mode: unknown }
  | { kind: 'missing-field'; field: string }
  | { kind: 'bandwidth-not-supported'; bandwidth: string }
  | { kind: 'channel-not-offered'; channel: string; bandwidth: string; offered: readonly string[] };

// The channel lists the router offers per bandwidth (field names from the router's own page code).
const OFFERED_FIELD: Readonly<Record<string, string>> = {
  '80': 'X_ZYXEL_AC80_Channels',
  '160': 'X_ZYXEL_AX160_Channels',
};

const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

/** The router's own spelling of "Auto" in the channel field. */
const AUTO_CHANNEL = '0';

/** The radio settings a saved snapshot of the router's object describes, in the page's own terms. */
export const radioOf = (snapshot: Json): RadioChange => ({
  channel: snapshot.AutoChannelEnable === true ? AUTO_CHANNEL : String(snapshot.channel),
  bandwidth: String(snapshot.bandwidth).replace(/MHz$/, ''),
  extcha: String(snapshot.extcha),
});

/**
 * The payload of Wireless > General for the 5 GHz main SSID, built the way the page builds it. Only
 * WPA2-Personal is supported: it is the one mode whose field mapping (secMode 255, wpaMode wpa2psk) is
 * read from the page code AND matches this router; anything else is refused rather than guessed.
 */
export const buildRadioPayload = (current: Json, radio: RadioChange): Result<Json, PayloadError> => {
  if (current.Index !== 5 || current.band !== '5GHz' || current.MainSSID !== true) {
    return err({ kind: 'not-the-5ghz-main-ssid', index: current.Index, band: current.band, mainSsid: current.MainSSID });
  }
  if (current.SecurityMode !== 'WPA2-Personal') {
    return err({ kind: 'unsupported-security-mode', mode: current.SecurityMode });
  }
  const offeredField = OFFERED_FIELD[radio.bandwidth];
  if (offeredField === undefined) return err({ kind: 'bandwidth-not-supported', bandwidth: radio.bandwidth });
  const offered = (str(current[offeredField]) ?? '').split(',').filter((c) => c !== '');
  if (radio.channel !== AUTO_CHANNEL && !offered.includes(radio.channel)) {
    return err({ kind: 'channel-not-offered', channel: radio.channel, bandwidth: radio.bandwidth, offered });
  }
  for (const field of ['SSID', 'PskDisplay', 'encryp', 'wlpmf']) {
    if (str(current[field]) === undefined || str(current[field]) === '') return err({ kind: 'missing-field', field });
  }
  return ok({
    oneSsidEnable: current.oneSsidEnable,
    Index: 5,
    wlEnable: current.wlEnable,
    X_ZYXEL_Multicast_Fwd: current.X_ZYXEL_Multicast_Fwd,
    oneSsidEnable_ori: current.oneSsidEnable_ori,
    SSID: current.SSID,
    upRate: current.upRate,
    downRate: current.downRate,
    MaxAssociatedDevices: current.MaxAssociatedDevices,
    wlHide: current.wlHide,
    secMode: 255,
    wpaMode: 'wpa2psk',
    wlpmf: current.wlpmf,
    AutoGenPSK: current.AutoGenPSK,
    psk_value: current.PskDisplay,
    encryp: current.encryp,
    RekeyingInterval: current.RekeyingInterval,
    X_ZYXEL_Preauth: current.X_ZYXEL_Preauth,
    X_ZYXEL_ReauthInterval: current.X_ZYXEL_ReauthInterval,
    RadiusServerIPAddr: current.RadiusServerIPAddr,
    RadiusServerPort: current.RadiusServerPort,
    RadiusSecret: current.RadiusSecret,
    RadiusAccountingPort: current.RadiusAccountingPort,
    div_wifiAdvance: true,
    channel: radio.channel,
    channel_changed: String(current.channel) === radio.channel ? 0 : 1,
    bandwidth: radio.bandwidth,
    extcha: radio.extcha,
    subnetObjAction: '',
    div_wifiSubnet: false,
  });
};

const SECRET_FIELDS: ReadonlySet<string> = new Set(['psk_value', 'RadiusSecret', 'PskDisplay', 'AutoGenPSKValue']);
export const maskSecrets = (o: Json): Json =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SECRET_FIELDS.has(k) ? '[hidden]' : v]));

const SHOWABLE = new Set([
  'Index', 'SSID', 'band', 'MainSSID', 'wlEnable', 'AutoChannelEnable', 'channel', 'bandwidth', 'extcha',
  'OperatingStandards', 'SecurityMode', 'radioenable',
]);
export const safeView = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([k]) => SHOWABLE.has(k)));

export const describeError = (e: PayloadError): string => {
  switch (e.kind) {
    case 'not-the-5ghz-main-ssid':
      return `refusing: this is not the 5 GHz main SSID (Index ${String(e.index)}, band ${String(e.band)}, main ${String(e.mainSsid)})`;
    case 'unsupported-security-mode':
      return `refusing: security mode ${String(e.mode)} is not one I have the field mapping for`;
    case 'missing-field':
      return `refusing: the router's object has no usable ${e.field}`;
    case 'bandwidth-not-supported':
      return `refusing: bandwidth ${e.bandwidth} is not one I know the channel list for (80 or 160)`;
    case 'channel-not-offered':
      return `refusing: channel ${e.channel} is not offered at ${e.bandwidth} MHz (offered: ${e.offered.join(' ')})`;
    default:
      return assertNever(e);
  }
};

// ---------------------------------------------------------------- imperative shell ---------------------

const HOST = process.env.ZYXEL_HOST ?? 'https://192.168.0.1';
const USER = process.env.ZYXEL_USER ?? 'admin';
const PASS_FILE = process.env.ZYXEL_PASS_FILE ?? '';
const SNAPSHOT = process.env.ZYXEL_SNAPSHOT ?? '/run/user/1000/zy-index5-before.json';

const parseRecord = (text: string): Json => {
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw)) throw new Error(`expected a JSON object, got: ${text.slice(0, 120)}`);
  return raw;
};
const aesEncrypt = (plain: string, key: Buffer, iv32: Buffer): string => {
  const cipher = createCipheriv('aes-256-cbc', key, iv32.subarray(0, 16));
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64');
};
const stripPkcs7 = (raw: Buffer): Buffer => {
  const padLen = raw[raw.length - 1] ?? 0;
  if (padLen < 1 || padLen > 16) return raw;
  return raw.subarray(raw.length - padLen).every((b) => b === padLen) ? raw.subarray(0, raw.length - padLen) : raw;
};
const decryptBody = (contentB64: string, ivB64: string, key: Buffer): Json => {
  const decipher = createDecipheriv('aes-256-cbc', key, Buffer.from(ivB64, 'base64').subarray(0, 16));
  const raw = Buffer.concat([decipher.update(Buffer.from(contentB64, 'base64')), decipher.final()]);
  return parseRecord(stripPkcs7(raw).toString('utf8'));
};
const decryptResponse = (text: string, key: Buffer): Json => {
  const obj = parseRecord(text);
  return typeof obj.content === 'string' && typeof obj.iv === 'string' ? decryptBody(obj.content, obj.iv, key) : obj;
};

let cookie = '';
let aesKey: Buffer = randomBytes(32);
let sessionKey = '';

const request = async (
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  body?: string,
  extraHeaders: Record<string, string> = {},
): Promise<string> => {
  const headers: Record<string, string> = { 'If-Modified-Since': 'Thu, 01 Jun 1970 00:00:00 GMT', ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${HOST}${url}`, { method, headers, body, signal: AbortSignal.timeout(20_000) });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0] ?? cookie;
  return await res.text();
};

const loginBody = (pub: KeyObject, key: Buffer, password: string): string => {
  const iv32 = randomBytes(32);
  const login = {
    Input_Account: USER,
    Input_Passwd: Buffer.from(password, 'utf8').toString('base64'),
    currLang: 'en',
    RememberPassword: '',
    SHA512_password: false,
  };
  return JSON.stringify({
    content: aesEncrypt(JSON.stringify(login), key, iv32),
    key: publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(key.toString('base64'), 'utf8')).toString('base64'),
    iv: iv32.toString('base64'),
  });
};

const login = async (): Promise<void> => {
  cookie = '';
  await request('GET', '/GetInfoNoLogin');
  const pem = parseRecord(await request('GET', '/getRSAPublickKey')).RSAPublicKey;
  if (typeof pem !== 'string' || pem === '') throw new Error('the router sent no RSA public key');
  aesKey = randomBytes(32);
  const password = readFileSync(PASS_FILE, 'utf8');
  const response = await request('POST', '/UserLogin', loginBody(createPublicKey(pem), aesKey, password), {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Origin: HOST,
    Referer: `${HOST}/`,
    'X-Requested-With': 'XMLHttpRequest',
  });
  let data: Json;
  try {
    data = decryptResponse(response, aesKey);
  } catch {
    data = parseRecord(response);
  }
  if (typeof data.sessionkey !== 'string' || data.sessionkey === '') {
    throw new Error(`login failed: ${typeof data.result === 'string' ? data.result : 'no session key'}`);
  }
  sessionKey = data.sessionkey;
};

const dalGet = async (oid: string): Promise<Json> => decryptResponse(await request('GET', `/cgi-bin/DAL?oid=${oid}`), aesKey);

const dalPut = async (oid: string, obj: Json): Promise<Json> => {
  const iv32 = randomBytes(32);
  const body = JSON.stringify({ content: aesEncrypt(JSON.stringify(obj), aesKey, iv32), iv: iv32.toString('base64') });
  const text = await request('PUT', `/cgi-bin/DAL?oid=${oid}&sessionkey=${sessionKey}`, body, {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    CSRFToken: sessionKey,
    Origin: HOST,
    Referer: `${HOST}/`,
  });
  return decryptResponse(text, aesKey);
};

const wlanEntries = async (): Promise<Json[]> => {
  const objects: unknown = (await dalGet('wlan')).Object;
  return Array.isArray(objects) ? objects.filter(isRecord) : [];
};
const main5g = (entries: readonly Json[]): Json | undefined => entries.find((e) => e.Index === 5);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const parseChange = (args: readonly string[]): RadioChange => {
  const [channel, bandwidth] = args;
  if (!channel || !/^\d+$/.test(channel) || !bandwidth || !/^\d+$/.test(bandwidth)) {
    throw new Error('usage: <mode> <channel> <bandwidth>   e.g. set 36 80');
  }
  return { channel, bandwidth, extcha: '0' };
};

const show = async (): Promise<void> => {
  await login();
  for (const e of await wlanEntries()) if (e.MainSSID === true) process.stdout.write(`${JSON.stringify(safeView(e))}\n`);
};

const dry = async (change: RadioChange): Promise<void> => {
  await login();
  const current = main5g(await wlanEntries());
  if (current === undefined) throw new Error('the router has no Index 5 entry');
  const built = buildRadioPayload(current, change);
  if (!built.ok) throw new Error(describeError(built.error));
  process.stdout.write(`# payload that would be sent (secrets masked):\n${JSON.stringify(maskSecrets(built.value), null, 1)}\n`);
};

const set = async (change: RadioChange, snapshot = true): Promise<void> => {
  await login();
  const before = main5g(await wlanEntries());
  if (before === undefined) throw new Error('the router has no Index 5 entry');
  const built = buildRadioPayload(before, change);
  if (!built.ok) throw new Error(describeError(built.error));
  if (snapshot) writeFileSync(SNAPSHOT, JSON.stringify(before), { mode: 0o600 });
  process.stdout.write(`# before: ${JSON.stringify(safeView(before))}\n# snapshot (RAM, contains the Wi-Fi key): ${SNAPSHOT}\n`);
  try {
    const result = await dalPut('wlan', built.value);
    process.stdout.write(`# PUT answered: result=${String(result.result)} ${typeof result.ReplyMsg === 'string' ? result.ReplyMsg : ''}\n`);
  } catch (e) {
    process.stdout.write(`# PUT connection dropped (the radio restarts, so this is expected): ${String(e).slice(0, 100)}\n`);
  }
  // The 5 GHz radio restarts; the host's own 5 GHz link drops with it. Keep trying until the router answers.
  const deadline = Date.now() + 240_000;
  let after: Json | undefined;
  while (Date.now() < deadline) {
    await sleep(8_000);
    try {
      await login();
      after = main5g(await wlanEntries());
      if (after !== undefined && String(after.channel) === change.channel) break;
      process.stdout.write(`# router answered, radio not on ${change.channel} yet: ${JSON.stringify(after === undefined ? {} : safeView(after))}\n`);
    } catch (e) {
      process.stdout.write(`# waiting for the router (${String(e).slice(0, 60)})\n`);
    }
  }
  if (after === undefined) throw new Error('the router did not answer again within 4 minutes');
  process.stdout.write(`# after:  ${JSON.stringify(safeView(after))}\n`);
  const applied =
    String(after.bandwidth).startsWith(change.bandwidth) &&
    (change.channel === AUTO_CHANNEL ? after.AutoChannelEnable === true : String(after.channel) === change.channel);
  process.stdout.write(applied ? '# APPLIED\n' : '# NOT APPLIED: the router kept the old radio settings (a silent no-op); the snapshot is untouched\n');
  if (!applied) process.exitCode = 2;
};

/** Put the radio back as the last snapshot had it (Auto channel included). */
const restore = async (): Promise<void> => {
  const raw: unknown = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
  if (!isRecord(raw)) throw new Error(`${SNAPSHOT} is not a router object`);
  const radio = radioOf(raw);
  process.stdout.write(`# restoring the snapshot's radio settings: ${JSON.stringify(radio)}\n`);
  await set(radio, false);
};

// An offline check of the pure core: nothing here touches the network.
const selftest = (): void => {
  const valid: Json = {
    Index: 5, band: '5GHz', MainSSID: true, SecurityMode: 'WPA2-Personal', SSID: 'x', PskDisplay: 'secret-value', encryp: 'aes', wlpmf: 'capable',
    channel: 104, X_ZYXEL_AC80_Channels: '36,40,44,48,52', X_ZYXEL_AX160_Channels: '36,40,44,48,52,56,60,64', RadiusSecret: 'r',
  };
  const change: RadioChange = { channel: '36', bandwidth: '80', extcha: '0' };
  const checks: Array<[string, boolean]> = [];
  const built = buildRadioPayload(valid, change);
  checks.push(['a valid object builds', built.ok]);
  checks.push(['the PSK is carried over unchanged', built.ok && built.value.psk_value === 'secret-value']);
  checks.push(['only the radio fields differ from the router object', built.ok && built.value.channel === '36' && built.value.bandwidth === '80' && built.value.channel_changed === 1]);
  checks.push(['an unchanged channel reports channel_changed 0', (() => { const r = buildRadioPayload({ ...valid, channel: 36 }, change); return r.ok && r.value.channel_changed === 0; })()]);
  checks.push(['masking hides both secrets', built.ok && maskSecrets(built.value).psk_value === '[hidden]' && maskSecrets(built.value).RadiusSecret === '[hidden]']);
  checks.push(['a 2.4 GHz entry is refused', !buildRadioPayload({ ...valid, Index: 1, band: '2.4GHz' }, change).ok]);
  checks.push(['a guest SSID is refused', !buildRadioPayload({ ...valid, MainSSID: false }, change).ok]);
  checks.push(['an unknown security mode is refused', !buildRadioPayload({ ...valid, SecurityMode: 'WPA3-Personal' }, change).ok]);
  checks.push(['a channel not offered at that width is refused', !buildRadioPayload(valid, { ...change, channel: '104' }).ok]);
  checks.push(['an unknown bandwidth is refused', !buildRadioPayload(valid, { ...change, bandwidth: '40' }).ok]);
  checks.push(['a missing PSK is refused', !buildRadioPayload({ ...valid, PskDisplay: '' }, change).ok]);
  checks.push(['no secret appears in the safe view', !JSON.stringify(safeView(valid)).includes('secret')]);
  const autoSnapshot: Json = { ...valid, AutoChannelEnable: true, channel: 104, bandwidth: '160MHz', extcha: 0 };
  checks.push(['a snapshot on Auto restores as channel 0 at its own width', JSON.stringify(radioOf(autoSnapshot)) === JSON.stringify({ channel: '0', bandwidth: '160', extcha: '0' })]);
  checks.push(['a snapshot on a fixed channel restores that channel', radioOf({ ...autoSnapshot, AutoChannelEnable: false, channel: 36, bandwidth: '80MHz' }).channel === '36']);
  checks.push(['Auto is accepted as a channel', buildRadioPayload(valid, { channel: '0', bandwidth: '160', extcha: '0' }).ok]);
  for (const [name, passed] of checks) process.stdout.write(`${passed ? 'ok  ' : 'FAIL'} ${name}\n`);
  if (checks.some(([, passed]) => !passed)) process.exitCode = 1;
};

const MODES: ReadonlyMap<string, (rest: readonly string[]) => Promise<void>> = new Map([
  ['show', () => show()],
  ['dry', (rest) => dry(parseChange(rest))],
  ['set', (rest) => set(parseChange(rest))],
  ['restore', () => restore()],
]);

const run = async (): Promise<void> => {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'selftest') return selftest();
  if (PASS_FILE === '') throw new Error('ZYXEL_PASS_FILE is not set');
  const handler = MODES.get(mode ?? '');
  if (handler === undefined) throw new Error('usage: selftest | show | dry <channel> <bandwidth> | set <channel> <bandwidth> | restore');
  return await handler(rest);
};

run().then(
  () => process.exit(process.exitCode ?? 0),
  (e: unknown) => {
    process.stderr.write(`${String(e)}\n`);
    process.exit(1);
  },
);
