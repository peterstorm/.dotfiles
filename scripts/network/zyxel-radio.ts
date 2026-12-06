// Change a radio (channel, bandwidth) of the Zyxel EX3600-T0 through its encrypted OPAL DAL API,
// the same way the router's own Wireless > General page does: one PUT of the main SSID's COMPLETE object
// (every value taken from the router's current object), with only the radio fields changed.
//
// <band> is 2g (the 2.4 GHz main SSID, Index 1) or 5g (the 5 GHz main SSID, Index 5). Widths `set` can ask for:
// 20 on 2g, 80 or 160 on 5g. `restore` can also put back what the router had (2.4 GHz 40 MHz, or 20/40 coexistence).
//
// modes:  selftest                           offline checks of the pure core; touches nothing
//         show                               login, print the safe fields of the main SSIDs, channel lists included
//         dry <band> <channel> <bandwidth>   login, build the payload, print it with secrets masked; writes nothing
//         set <band> <channel> <bandwidth>   snapshot the radio fields to RAM, PUT, wait for the radio, verify
//         restore <band>                     put the radio back as its last snapshot had it (Auto channel included)
//         fetch </path>                      login, GET a path and print it: the router's own UI code, to verify a field mapping
// A radio change restarts that band: never change the band the machine you run this on is connected through.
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

type Band = '2g' | '5g';

/** Each band's main SSID entry in the router's `wlan` object. */
const BANDS: Readonly<Record<Band, Readonly<{ index: number; label: string }>>> = {
  '2g': { index: 1, label: '2.4GHz' },
  '5g': { index: 5, label: '5GHz' },
};

type RadioChange = Readonly<{ band: Band; channel: string; bandwidth: string; extcha: string }>;

type PayloadError =
  | { kind: 'unknown-band'; raw: unknown }
  | { kind: 'not-the-main-ssid'; wanted: Band; index: unknown; band: unknown; mainSsid: unknown }
  | { kind: 'unsupported-security-mode'; mode: unknown }
  | { kind: 'missing-field'; field: string }
  | { kind: 'width-not-supported'; band: Band; bandwidth: string; extcha: string; supported: readonly string[] }
  | { kind: 'channel-not-offered'; channel: string; bandwidth: string; offered: readonly string[] };

/**
 * The channel list the router offers, by band and "width/sideband" in the page's own values (read from its
 * channelListUpdate): 20 MHz reads PossibleChannels, 40 MHz the lower or upper sideband list, 80 and 160 their own.
 * On 2.4 GHz the page calls 20/40 coexistence width "0" and gives it the 40 MHz lists. Widths other than 20 on 2.4 GHz
 * exist here so a rollback can put back what the router had; `set` always asks for sideband 0.
 */
const OFFERED_FIELD: Readonly<Record<Band, Readonly<Record<string, string>>>> = {
  '2g': {
    '20/0': 'PossibleChannels',
    '40/1': 'X_ZYXEL_LowerChannels',
    '40/2': 'X_ZYXEL_UpperChannels',
    '0/1': 'X_ZYXEL_LowerChannels',
    '0/2': 'X_ZYXEL_UpperChannels',
  },
  '5g': { '80/0': 'X_ZYXEL_AC80_Channels', '160/0': 'X_ZYXEL_AX160_Channels' },
};

const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

/** The router's own spelling of "Auto" in the channel field. */
const AUTO_CHANNEL = '0';

/** Parse the band argument at the edge: everything past this point holds a Band, never a string. */
export const parseBand = (raw: string | undefined): Result<Band, PayloadError> =>
  raw === '2g' || raw === '5g' ? ok(raw) : err({ kind: 'unknown-band', raw });

/** The page's own value for the width: "40MHz" with 20/40 coexistence on is "0" on 2.4 GHz, otherwise the MHz number. */
const widthOf = (entry: Json, band: Band): string => {
  const mhz = String(entry.bandwidth).replace(/MHz$/, '');
  return mhz === '40' && band === '2g' && entry.X_ZYXEL_OBSS_coex === true ? '0' : mhz;
};

/** The radio settings a router object (or a saved snapshot of one) describes, in the page's own terms. */
export const radioOf = (entry: Json, band: Band): RadioChange => ({
  band,
  channel: entry.AutoChannelEnable === true ? AUTO_CHANNEL : String(entry.channel),
  bandwidth: widthOf(entry, band),
  extcha: String(entry.extcha),
});

const SNAPSHOT_FIELDS = ['AutoChannelEnable', 'channel', 'bandwidth', 'extcha', 'X_ZYXEL_OBSS_coex'] as const;

/** What a snapshot keeps of the router's object: the radio fields only, so it holds no secret. */
export const snapshotOf = (entry: Json): Json => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, entry[f]]));

/**
 * Has the router's object reached the radio settings asked for? Channel and width are read the way the page reads
 * them (radioOf): a fixed channel only counts once Auto is off, since an Auto radio can sit on the very channel that
 * was asked for; asking for Auto counts as soon as the flag is on, whatever channel the router then picked. The
 * sideband is not compared: it only means something at 40 MHz and the router reports it loosely elsewhere.
 */
export const appliedOn = (entry: Json, change: RadioChange): boolean => {
  const now = radioOf(entry, change.band);
  return now.bandwidth === change.bandwidth && now.channel === change.channel;
};

/**
 * The payload of Wireless > General for a band's main SSID, built the way the page builds it. Only
 * WPA2-Personal is supported: it is the one mode whose field mapping (secMode 255, wpaMode wpa2psk) is
 * read from the page code AND matches this router; anything else is refused rather than guessed.
 */
export const buildRadioPayload = (current: Json, radio: RadioChange): Result<Json, PayloadError> => {
  const { index, label } = BANDS[radio.band];
  if (current.Index !== index || current.band !== label || current.MainSSID !== true) {
    return err({ kind: 'not-the-main-ssid', wanted: radio.band, index: current.Index, band: current.band, mainSsid: current.MainSSID });
  }
  if (current.SecurityMode !== 'WPA2-Personal') {
    return err({ kind: 'unsupported-security-mode', mode: current.SecurityMode });
  }
  const offeredField: string | undefined = OFFERED_FIELD[radio.band][`${radio.bandwidth}/${radio.extcha}`];
  if (offeredField === undefined) {
    return err({
      kind: 'width-not-supported',
      band: radio.band,
      bandwidth: radio.bandwidth,
      extcha: radio.extcha,
      supported: Object.keys(OFFERED_FIELD[radio.band]),
    });
  }
  const offered = (str(current[offeredField]) ?? '').split(',').filter((c) => c !== '');
  if (radio.channel !== AUTO_CHANNEL && !offered.includes(radio.channel)) {
    return err({ kind: 'channel-not-offered', channel: radio.channel, bandwidth: radio.bandwidth, offered });
  }
  for (const field of ['SSID', 'PskDisplay', 'encryp', 'wlpmf']) {
    if (str(current[field]) === undefined || str(current[field]) === '') return err({ kind: 'missing-field', field });
  }
  return ok({
    oneSsidEnable: current.oneSsidEnable,
    Index: index,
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
    channel_changed: radioOf(current, radio.band).channel === radio.channel ? 0 : 1,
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
  'X_ZYXEL_OBSS_coex', 'OperatingStandards', 'SecurityMode', 'radioenable',
]);
/** The fields that are safe to print: the radio's state, and the channel lists (any field ending in "Channels"). */
export const safeView = (o: Json): Json =>
  Object.fromEntries(Object.entries(o).filter(([k]) => SHOWABLE.has(k) || k.endsWith('Channels')));

export const describeError = (e: PayloadError): string => {
  switch (e.kind) {
    case 'unknown-band':
      return `refusing: band ${String(e.raw)} is not 2g or 5g`;
    case 'not-the-main-ssid':
      return `refusing: this is not the ${e.wanted} main SSID (Index ${String(e.index)}, band ${String(e.band)}, main ${String(e.mainSsid)})`;
    case 'unsupported-security-mode':
      return `refusing: security mode ${String(e.mode)} is not one I have the field mapping for`;
    case 'missing-field':
      return `refusing: the router's object has no usable ${e.field}`;
    case 'width-not-supported':
      return `refusing: width ${e.bandwidth} with sideband ${e.extcha} is not one I know the channel list for on ${e.band} (known width/sideband: ${e.supported.join(' ')})`;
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
const SNAPSHOT_DIR = process.env.ZYXEL_SNAPSHOT_DIR ?? '/run/user/1000';
const snapshotPath = (band: Band): string => `${SNAPSHOT_DIR}/zy-index${BANDS[band].index}-before.json`;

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
const mainEntry = (entries: readonly Json[], band: Band): Json | undefined => entries.find((e) => e.Index === BANDS[band].index);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const bandOrThrow = (raw: string | undefined): Band => {
  const band = parseBand(raw);
  if (!band.ok) throw new Error(describeError(band.error));
  return band.value;
};

const parseChange = (args: readonly string[]): RadioChange => {
  const [band, channel, bandwidth] = args;
  if (!channel || !/^\d+$/.test(channel) || !bandwidth || !/^\d+$/.test(bandwidth)) {
    throw new Error('usage: <mode> <band> <channel> <bandwidth>   e.g. set 5g 36 80   or   set 2g 1 20');
  }
  return { band: bandOrThrow(band), channel, bandwidth, extcha: '0' };
};

const show = async (): Promise<void> => {
  await login();
  for (const e of await wlanEntries()) if (e.MainSSID === true) process.stdout.write(`${JSON.stringify(safeView(e))}\n`);
};

const fetchPath = async (path: string): Promise<void> => {
  if (!path.startsWith('/')) throw new Error('usage: fetch </path>   e.g. fetch /static/js/app.networksetting.js');
  await login();
  process.stdout.write(await request('GET', path));
};

/** Log in, read the band's main SSID and build the payload for the change; throws when the router cannot be understood. */
const planChange = async (change: RadioChange): Promise<{ before: Json; payload: Json }> => {
  await login();
  const before = mainEntry(await wlanEntries(), change.band);
  if (before === undefined) throw new Error(`the router has no Index ${BANDS[change.band].index} entry`);
  const built = buildRadioPayload(before, change);
  if (!built.ok) throw new Error(describeError(built.error));
  return { before, payload: built.value };
};

const dry = async (change: RadioChange): Promise<void> => {
  const { payload } = await planChange(change);
  process.stdout.write(`# payload that would be sent (secrets masked):\n${JSON.stringify(maskSecrets(payload), null, 1)}\n`);
};

const set = async (change: RadioChange, snapshot = true): Promise<void> => {
  const { before, payload } = await planChange(change);
  if (snapshot) writeFileSync(snapshotPath(change.band), JSON.stringify(snapshotOf(before)), { mode: 0o600 });
  process.stdout.write(`# before: ${JSON.stringify(safeView(before))}\n# snapshot (radio fields only, no secret): ${snapshotPath(change.band)}\n`);
  try {
    const result = await dalPut('wlan', payload);
    process.stdout.write(`# PUT answered: result=${String(result.result)} ${typeof result.ReplyMsg === 'string' ? result.ReplyMsg : ''}\n`);
  } catch (e) {
    process.stdout.write(`# PUT connection dropped (the radio restarts, so this is expected): ${String(e).slice(0, 100)}\n`);
  }
  // The radio restarts; a host connected through that band loses its link with it. Keep trying until the router answers.
  const deadline = Date.now() + 240_000;
  let after: Json | undefined;
  while (Date.now() < deadline) {
    await sleep(8_000);
    try {
      await login();
      after = mainEntry(await wlanEntries(), change.band);
      if (after !== undefined && appliedOn(after, change)) break;
      process.stdout.write(`# router answered, radio not on ${change.channel} yet: ${JSON.stringify(after === undefined ? {} : safeView(after))}\n`);
    } catch (e) {
      process.stdout.write(`# waiting for the router (${String(e).slice(0, 60)})\n`);
    }
  }
  if (after === undefined) throw new Error('the router did not answer again within 4 minutes');
  process.stdout.write(`# after:  ${JSON.stringify(safeView(after))}\n`);
  const applied = appliedOn(after, change);
  process.stdout.write(applied ? '# APPLIED\n' : '# NOT APPLIED: the router kept the old radio settings (a silent no-op); the snapshot is untouched\n');
  if (!applied) process.exitCode = 2;
};

/** Put the radio back as its last snapshot had it (Auto channel included). */
const restore = async (band: Band): Promise<void> => {
  const raw: unknown = JSON.parse(readFileSync(snapshotPath(band), 'utf8'));
  if (!isRecord(raw)) throw new Error(`${snapshotPath(band)} is not a router object`);
  const radio = radioOf(raw, band);
  process.stdout.write(`# restoring the snapshot's radio settings: ${JSON.stringify(radio)}\n`);
  await set(radio, false);
};

// An offline check of the pure core: nothing here touches the network.
const selftest = (): void => {
  const valid5: Json = {
    Index: 5, band: '5GHz', MainSSID: true, SecurityMode: 'WPA2-Personal', SSID: 'x', PskDisplay: 'secret-value', encryp: 'aes', wlpmf: 'capable',
    AutoChannelEnable: true, channel: 104, bandwidth: '160MHz', extcha: 0, RadiusSecret: 'r',
    X_ZYXEL_AC80_Channels: '36,40,44,48,52', X_ZYXEL_AX160_Channels: '36,40,44,48,52,56,60,64',
  };
  const valid2: Json = {
    ...valid5, Index: 1, band: '2.4GHz', channel: 3, bandwidth: '40MHz', extcha: 1, X_ZYXEL_OBSS_coex: true,
    PossibleChannels: '1,2,3,4,5,6,7,8,9,10,11,12,13', X_ZYXEL_LowerChannels: '1,2,3,4,5,6,7,8,9', X_ZYXEL_UpperChannels: '5,6,7,8,9,10,11,12,13',
  };
  const to5: RadioChange = { band: '5g', channel: '36', bandwidth: '80', extcha: '0' };
  const to2: RadioChange = { band: '2g', channel: '1', bandwidth: '20', extcha: '0' };
  const built5 = buildRadioPayload(valid5, to5);
  const built2 = buildRadioPayload(valid2, to2);
  const refused = (r: Result<Json, PayloadError>): boolean => !r.ok;
  const checks: Array<[string, boolean]> = [
    ['a valid 5 GHz object builds', built5.ok],
    ['the PSK is carried over unchanged', built5.ok && built5.value.psk_value === 'secret-value'],
    ['only the radio fields differ from the router object', built5.ok && built5.value.channel === '36' && built5.value.bandwidth === '80' && built5.value.channel_changed === 1],
    ['a fixed channel it already sits on reports channel_changed 0', (() => { const r = buildRadioPayload({ ...valid5, AutoChannelEnable: false, channel: 36 }, to5); return r.ok && r.value.channel_changed === 0; })()],
    ['leaving Auto for the channel Auto picked still reports channel_changed 1', (() => { const r = buildRadioPayload({ ...valid5, channel: 36 }, to5); return r.ok && r.value.channel_changed === 1; })()],
    ['masking hides both secrets', built5.ok && maskSecrets(built5.value).psk_value === '[hidden]' && maskSecrets(built5.value).RadiusSecret === '[hidden]'],
    ['a valid 2.4 GHz object builds, as Index 1', built2.ok && built2.value.Index === 1 && built2.value.bandwidth === '20' && built2.value.channel === '1'],
    ['2.4 GHz channels come from the 2.4 GHz list: 13 is offered', buildRadioPayload(valid2, { ...to2, channel: '13' }).ok],
    ['2.4 GHz channels come from the 2.4 GHz list: 14 is not', refused(buildRadioPayload(valid2, { ...to2, channel: '14' }))],
    ['a 5 GHz entry is refused when 2.4 GHz was asked for', refused(buildRadioPayload(valid5, to2))],
    ['a 2.4 GHz entry is refused when 5 GHz was asked for', refused(buildRadioPayload(valid2, to5))],
    ['a guest SSID is refused', refused(buildRadioPayload({ ...valid5, MainSSID: false }, to5))],
    ['an unknown security mode is refused', refused(buildRadioPayload({ ...valid5, SecurityMode: 'WPA3-Personal' }, to5))],
    ['a 5 GHz channel not offered at that width is refused', refused(buildRadioPayload(valid5, { ...to5, channel: '104' }))],
    ['40 MHz is refused on 5 GHz', refused(buildRadioPayload(valid5, { ...to5, bandwidth: '40' }))],
    ['20 MHz is refused on 5 GHz', refused(buildRadioPayload(valid5, { ...to5, bandwidth: '20' }))],
    ['80 MHz is refused on 2.4 GHz', refused(buildRadioPayload(valid2, { ...to2, bandwidth: '80' }))],
    ['a missing PSK is refused', refused(buildRadioPayload({ ...valid5, PskDisplay: '' }, to5))],
    ['Auto is accepted as a channel', buildRadioPayload(valid5, { ...to5, channel: '0', bandwidth: '160' }).ok],
    ['no secret appears in the safe view', !JSON.stringify(safeView(valid5)).includes('secret')],
    ['the safe view shows the channel lists', 'PossibleChannels' in safeView(valid2) && 'X_ZYXEL_AC80_Channels' in safeView(valid5)],
    ['a snapshot keeps the radio fields and no secret', (() => { const s = snapshotOf(valid5); return !JSON.stringify(s).includes('secret') && JSON.stringify(radioOf(s, '5g')) === JSON.stringify(radioOf(valid5, '5g')); })()],
    ['a snapshot on Auto restores as channel 0 at its own width', JSON.stringify(radioOf(snapshotOf(valid5), '5g')) === JSON.stringify({ band: '5g', channel: '0', bandwidth: '160', extcha: '0' })],
    ['a snapshot on a fixed channel restores that channel', radioOf({ ...valid5, AutoChannelEnable: false, channel: 36, bandwidth: '80MHz' }, '5g').channel === '36'],
    ['Auto asked for: applied once the Auto flag is on, whatever channel it picked', appliedOn(valid5, { ...to5, channel: '0', bandwidth: '160' })],
    ['a fixed channel asked for: not applied while the router is still on Auto', !appliedOn({ ...valid5, channel: 36, bandwidth: '80MHz' }, to5)],
    ['a fixed channel asked for: applied when channel and width match', appliedOn({ ...valid5, AutoChannelEnable: false, channel: 36, bandwidth: '80MHz' }, to5)],
    ['a width mismatch is not applied', !appliedOn({ ...valid5, AutoChannelEnable: false, channel: 36, bandwidth: '160MHz' }, to5)],
    ['a 2.4 GHz radio on 20/40 coexistence reads as width 0 on its sideband', JSON.stringify(radioOf(snapshotOf(valid2), '2g')) === JSON.stringify({ band: '2g', channel: '0', bandwidth: '0', extcha: '1' })],
    ['the 2.4 GHz state the router had can be put back exactly', (() => { const r = buildRadioPayload(valid2, radioOf(snapshotOf(valid2), '2g')); return r.ok && r.value.bandwidth === '0' && r.value.extcha === '1' && r.value.channel === '0' && r.value.channel_changed === 0; })()],
    ['40 MHz without coexistence is a plain 40', radioOf({ ...valid2, X_ZYXEL_OBSS_coex: false }, '2g').bandwidth === '40'],
    ['the coexistence value 0 is a 2.4 GHz notion only', radioOf({ ...valid5, bandwidth: '40MHz', X_ZYXEL_OBSS_coex: true }, '5g').bandwidth === '40'],
    ['40 MHz lower-sideband channels come from the lower list', buildRadioPayload(valid2, { band: '2g', channel: '9', bandwidth: '40', extcha: '1' }).ok && refused(buildRadioPayload(valid2, { band: '2g', channel: '10', bandwidth: '40', extcha: '1' }))],
    ['40 MHz upper-sideband channels come from the upper list', buildRadioPayload(valid2, { band: '2g', channel: '5', bandwidth: '40', extcha: '2' }).ok && refused(buildRadioPayload(valid2, { band: '2g', channel: '4', bandwidth: '40', extcha: '2' }))],
    ['asking for 20/40 coexistence is applied when the router reports 40MHz with coexistence on', appliedOn({ ...valid2, AutoChannelEnable: false, channel: 1 }, { band: '2g', channel: '1', bandwidth: '0', extcha: '1' })],
    ['asking for 20 MHz is not applied while the router still reports 40MHz', !appliedOn({ ...valid2, AutoChannelEnable: false, channel: 1 }, to2)],
    ['the band parses from 2g and 5g only', parseBand('2g').ok && parseBand('5g').ok && !parseBand('wifi').ok && !parseBand(undefined).ok],
  ];
  for (const [name, passed] of checks) process.stdout.write(`${passed ? 'ok  ' : 'FAIL'} ${name}\n`);
  if (checks.some(([, passed]) => !passed)) process.exitCode = 1;
};

const MODES: ReadonlyMap<string, (rest: readonly string[]) => Promise<void>> = new Map([
  ['show', () => show()],
  ['dry', (rest) => dry(parseChange(rest))],
  ['set', (rest) => set(parseChange(rest))],
  ['restore', (rest) => restore(bandOrThrow(rest[0]))],
  ['fetch', (rest) => fetchPath(rest[0] ?? '')],
]);

const run = async (): Promise<void> => {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'selftest') return selftest();
  if (PASS_FILE === '') throw new Error('ZYXEL_PASS_FILE is not set');
  const handler = MODES.get(mode ?? '');
  if (handler === undefined) {
    throw new Error('usage: selftest | show | dry <band> <channel> <bandwidth> | set <band> <channel> <bandwidth> | restore <band> | fetch </path>   (band: 2g | 5g)');
  }
  return await handler(rest);
};

run().then(
  () => process.exit(process.exitCode ?? 0),
  (e: unknown) => {
    process.stderr.write(`${String(e)}\n`);
    process.exit(1);
  },
);
