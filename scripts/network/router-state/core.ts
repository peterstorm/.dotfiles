// Pure core of the router desired-state tool: parse the desired state (routers.json), compare it with what a
// router reports, and build the writes that would bring it back. No I/O, no clock, no environment.
//
// The write payloads are the ones each router's own Wireless > General page sends (read from its app.js):
// one PUT of the band's main SSID per band, every field not under desired control carried over from the
// router's current object. Reservations are the Static DHCP page's rows. The LAN block is compared only:
// renumbering a router is a cutover, not a drift fix (vault: homelab/network/zyxel-ex3600-router-migration).

export type Json = Readonly<Record<string, unknown>>;
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
export const assertNever = (x: never): never => {
  throw new Error(`unreachable: ${JSON.stringify(x)}`);
};
export const isRecord = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const records = (x: unknown): readonly Json[] => (Array.isArray(x) ? x.filter(isRecord) : []);
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);

// ---------------------------------------------------------------- desired state --------------------------

export type Model = 'NR5111' | 'EX3600-T0';
export type Transport = 'plain' | 'opal';
export type Band = '2g' | '5g';
export const BANDS: readonly Band[] = ['2g', '5g'];

/** Each band's main SSID in the router's `wlan` list: both models put the 5 GHz main SSID after four 2.4 GHz slots. */
export const MAIN_INDEX: Readonly<Record<Band, number>> = { '2g': 1, '5g': 5 };
const BAND_LABEL: Readonly<Record<Band, string>> = { '2g': '2.4GHz', '5g': '5GHz' };

/** Security modes per model whose General-page write mapping was read from that model's own page code. */
type Security = 'WPA2-Personal' | 'WPA3-Personal-Transition';
const WPA_MODE: Readonly<Record<Model, Partial<Record<Security, string>>>> = {
  NR5111: { 'WPA2-Personal': 'wpa2psk', 'WPA3-Personal-Transition': 'wpa2wpa3psk' },
  'EX3600-T0': { 'WPA2-Personal': 'wpa2psk' },
};

/** Fixed widths only: 20 MHz on 2.4 GHz, 80 or 160 on 5 GHz. Auto and 40 MHz are not desired states here. */
type Width = 20 | 80 | 160;
const WIDTHS: Readonly<Record<Band, readonly Width[]>> = { '2g': [20], '5g': [80, 160] };
/** The router field listing the channels the page offers at a width (the page's channelListUpdate). */
const OFFERED_FIELD: Readonly<Record<Width, string>> = {
  20: 'PossibleChannels',
  80: 'X_ZYXEL_AC80_Channels',
  160: 'X_ZYXEL_AX160_Channels',
};

export type WifiBand = Readonly<{ ssid: string; security: Security; pskEnv: string; channel: number; width: Width }>;
export type Reservation = Readonly<{ mac: string; ip: string; name: string }>;
export type Lan = Readonly<{ ipAddress: string; dhcpMin: string; dhcpMax: string }>;
export type Router = Readonly<{
  id: string;
  model: Model;
  host: string;
  transport: Transport;
  login: Readonly<{ userEnv: string; passwordEnv: string }>;
  lan: Lan;
  reservations: readonly Reservation[];
  wifi: Readonly<Record<Band, WifiBand>>;
}>;

export type ParseError = Readonly<{ kind: 'invalid-desired-state'; path: string; problem: string }>;
const bad = (path: string, problem: string): Result<never, ParseError> => err({ kind: 'invalid-desired-state', path, problem });

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

const parseIp = (raw: unknown, path: string): Result<string, ParseError> => {
  if (typeof raw !== 'string') return bad(path, `not an IPv4 address: ${String(raw)}`);
  const m = IPV4.exec(raw);
  return m !== null && m.slice(1).every((o) => Number(o) <= 255) ? ok(raw) : bad(path, `not an IPv4 address: ${raw}`);
};
const parseEnv = (raw: unknown, path: string): Result<string, ParseError> =>
  typeof raw === 'string' && ENV_NAME.test(raw) ? ok(raw) : bad(path, `not an environment variable name: ${String(raw)}`);

const parseBandSettings = (raw: unknown, model: Model, band: Band, path: string): Result<WifiBand, ParseError> => {
  if (!isRecord(raw)) return bad(path, 'missing');
  const ssid = str(raw.ssid);
  if (ssid === undefined || ssid.length < 1 || ssid.length > 32) return bad(`${path}.ssid`, 'an SSID is 1-32 characters');
  const security = raw.security;
  if (security !== 'WPA2-Personal' && security !== 'WPA3-Personal-Transition') return bad(`${path}.security`, `unknown mode ${String(security)}`);
  if (WPA_MODE[model][security] === undefined) return bad(`${path}.security`, `${security} has no verified write mapping on ${model}`);
  const pskEnv = parseEnv(raw.pskEnv, `${path}.pskEnv`);
  if (!pskEnv.ok) return pskEnv;
  const width = WIDTHS[band].find((w) => w === raw.bandwidth);
  if (width === undefined) return bad(`${path}.bandwidth`, `${String(raw.bandwidth)} MHz is not one of ${WIDTHS[band].join('/')} on ${band}`);
  const channel = raw.channel;
  if (typeof channel !== 'number' || !Number.isInteger(channel) || channel < 1) return bad(`${path}.channel`, 'a fixed channel number (Auto is not a desired state)');
  return ok({ ssid, security, pskEnv: pskEnv.value, channel, width });
};

const parseRouter = (id: string, raw: unknown): Result<Router, ParseError> => {
  const at = `routers.${id}`;
  if (!isRecord(raw)) return bad(at, 'not an object');
  const model = raw.model;
  if (model !== 'NR5111' && model !== 'EX3600-T0') return bad(`${at}.model`, `unknown model ${String(model)}`);
  const transport = raw.transport;
  if (transport !== 'plain' && transport !== 'opal') return bad(`${at}.transport`, `unknown transport ${String(transport)}`);
  const host = str(raw.host);
  if (host === undefined || !/^https:\/\/[^/]+$/.test(host)) return bad(`${at}.host`, 'an https:// origin without a path');
  if (!isRecord(raw.login)) return bad(`${at}.login`, 'missing');
  const userEnv = parseEnv(raw.login.userEnv, `${at}.login.userEnv`);
  if (!userEnv.ok) return userEnv;
  const passwordEnv = parseEnv(raw.login.passwordEnv, `${at}.login.passwordEnv`);
  if (!passwordEnv.ok) return passwordEnv;
  if (!isRecord(raw.lan)) return bad(`${at}.lan`, 'missing');
  const ipAddress = parseIp(raw.lan.ipAddress, `${at}.lan.ipAddress`);
  const dhcpMin = parseIp(raw.lan.dhcpMin, `${at}.lan.dhcpMin`);
  const dhcpMax = parseIp(raw.lan.dhcpMax, `${at}.lan.dhcpMax`);
  if (!ipAddress.ok) return ipAddress;
  if (!dhcpMin.ok) return dhcpMin;
  if (!dhcpMax.ok) return dhcpMax;
  if (!Array.isArray(raw.reservations)) return bad(`${at}.reservations`, 'not a list');
  const reservations: Reservation[] = [];
  for (const [i, r] of raw.reservations.entries()) {
    const path = `${at}.reservations[${i}]`;
    if (!isRecord(r)) return bad(path, 'not an object');
    const mac = str(r.mac)?.toLowerCase();
    if (mac === undefined || !MAC.test(mac)) return bad(`${path}.mac`, `not a MAC address: ${String(r.mac)}`);
    const ip = parseIp(r.ip, `${path}.ip`);
    if (!ip.ok) return ip;
    reservations.push({ mac, ip: ip.value, name: str(r.name) ?? '' });
  }
  const macs = new Set(reservations.map((r) => r.mac));
  const ips = new Set(reservations.map((r) => r.ip));
  if (macs.size !== reservations.length || ips.size !== reservations.length) return bad(`${at}.reservations`, 'a MAC or an IP appears twice');
  if (!isRecord(raw.wifi)) return bad(`${at}.wifi`, 'missing');
  const two = parseBandSettings(raw.wifi['2g'], model, '2g', `${at}.wifi.2g`);
  if (!two.ok) return two;
  const five = parseBandSettings(raw.wifi['5g'], model, '5g', `${at}.wifi.5g`);
  if (!five.ok) return five;
  return ok({
    id,
    model,
    host,
    transport,
    login: { userEnv: userEnv.value, passwordEnv: passwordEnv.value },
    lan: { ipAddress: ipAddress.value, dhcpMin: dhcpMin.value, dhcpMax: dhcpMax.value },
    reservations,
    wifi: { '2g': two.value, '5g': five.value },
  });
};

/** routers.json -> every router, or the first problem found. */
export const parseDesired = (raw: unknown): Result<readonly Router[], ParseError> => {
  if (!isRecord(raw) || !isRecord(raw.routers)) return bad('routers', 'missing');
  const routers: Router[] = [];
  for (const [id, r] of Object.entries(raw.routers)) {
    const parsed = parseRouter(id, r);
    if (!parsed.ok) return parsed;
    routers.push(parsed.value);
  }
  return routers.length > 0 ? ok(routers) : bad('routers', 'empty');
};

// ---------------------------------------------------------------- comparison ------------------------------

/** One field the router does not have as desired. Secrets never appear: a PSK difference reads "differs". */
export type Drift = Readonly<{ area: 'wifi' | 'lan' | 'reservation'; what: string; want: string; have: string }>;
/** A desired field the router's reply did not contain, so it could not be compared (an unknown firmware shape). */
export type Unverifiable = Readonly<{ area: 'wifi' | 'lan' | 'reservation'; what: string }>;
export type Comparison = Readonly<{ drifts: readonly Drift[]; unverifiable: readonly Unverifiable[] }>;

const compare = (
  area: Drift['area'],
  what: string,
  want: string,
  have: unknown,
): { drift?: Drift; unverifiable?: Unverifiable } => {
  if (have === undefined || have === null) return { unverifiable: { area, what } };
  const shown = String(have);
  return shown === want ? {} : { drift: { area, what, want, have: shown } };
};

const collect = (parts: ReadonlyArray<{ drift?: Drift; unverifiable?: Unverifiable }>): Comparison => ({
  drifts: parts.flatMap((p) => (p.drift ? [p.drift] : [])),
  unverifiable: parts.flatMap((p) => (p.unverifiable ? [p.unverifiable] : [])),
});

export const mainEntry = (entries: readonly Json[], band: Band): Json | undefined =>
  entries.find((e) => e.Index === MAIN_INDEX[band]);

/** The router's `wlan` reply -> its entries. */
export const wlanEntries = (reply: Json): readonly Json[] => records(reply.Object);

/** Compare one band's main SSID with the desired settings. `psk` is the desired PSK, compared but never shown. */
export const diffBand = (band: Band, want: WifiBand, psk: string, entry: Json | undefined): Comparison => {
  const what = (field: string): string => `${band} ${field}`;
  if (entry === undefined) return { drifts: [{ area: 'wifi', what: what('main SSID'), want: `Index ${MAIN_INDEX[band]}`, have: 'absent' }], unverifiable: [] };
  const pskState = entry.PskDisplay === undefined ? undefined : entry.PskDisplay === psk ? 'matches' : 'differs';
  return collect([
    compare('wifi', what('band'), BAND_LABEL[band], entry.band),
    compare('wifi', what('SSID'), want.ssid, entry.SSID),
    compare('wifi', what('enabled'), 'true', entry.wlEnable),
    compare('wifi', what('hidden'), 'false', entry.wlHide),
    compare('wifi', what('security'), want.security, entry.SecurityMode),
    compare('wifi', what('PSK'), 'matches', pskState),
    compare('wifi', what('Auto channel'), 'false', entry.AutoChannelEnable),
    compare('wifi', what('channel'), String(want.channel), entry.channel),
    compare('wifi', what('width'), `${want.width}MHz`, entry.bandwidth),
    // Absent on firmware without One SSID; only the split matters, so absence is fine here.
    entry.oneSsidEnable === undefined ? {} : compare('wifi', what('One SSID'), 'false', entry.oneSsidEnable),
  ]);
};

/** Compare the LAN block (`lan` reply, first object). */
export const diffLan = (want: Lan, reply: Json): Comparison => {
  const lan = records(reply.Object)[0] ?? {};
  return collect([
    compare('lan', 'router address', want.ipAddress, lan.IPAddress),
    compare('lan', 'DHCP pool start', want.dhcpMin, lan.DHCP_MinAddress),
    compare('lan', 'DHCP pool end', want.dhcpMax, lan.DHCP_MaxAddress),
  ]);
};

export type ReservationRow = Readonly<{ index: number; mac: string; ip: string; enabled: boolean }>;

/**
 * The `static_dhcp` reply -> its rows. The NR5111 nests them in Object[0].StaticDHCPList; a reply whose
 * objects are the rows themselves is read too. undefined when the reply has neither shape.
 */
export const reservationRows = (reply: Json): readonly ReservationRow[] | undefined => {
  const objects = records(reply.Object);
  const nested = objects[0]?.StaticDHCPList;
  const rows = Array.isArray(nested) ? records(nested) : objects.filter((o) => 'MACAddr' in o);
  if (!Array.isArray(nested) && rows.length === 0 && objects.length > 0) return undefined;
  return rows.flatMap((r) => {
    const mac = str(r.MACAddr)?.toLowerCase();
    const ip = str(r.IPAddr);
    return typeof r.Index === 'number' && mac !== undefined && ip !== undefined
      ? [{ index: r.Index, mac, ip, enabled: r.Enable !== false }]
      : [];
  });
};

/** What reservations need: rows to add, and rows that hold a desired IP or MAC wrongly (to delete first). */
export type ReservationPlan = Readonly<{ add: readonly Reservation[]; remove: readonly ReservationRow[] }>;

export const planReservations = (want: readonly Reservation[], rows: readonly ReservationRow[]): ReservationPlan => {
  const exact = (r: Reservation): boolean => rows.some((row) => row.mac === r.mac && row.ip === r.ip && row.enabled);
  const missing = want.filter((r) => !exact(r));
  // A row that claims a missing reservation's MAC or IP with the other half wrong (or disabled) is in the way:
  // the router keys rows by MAC and refuses a second row for an IP, and a PUT will not re-key a row.
  const remove = rows.filter((row) => missing.some((r) => row.mac === r.mac || row.ip === r.ip));
  return { add: missing, remove };
};

export const diffReservations = (want: readonly Reservation[], rows: readonly ReservationRow[] | undefined): Comparison => {
  if (rows === undefined) return { drifts: [], unverifiable: [{ area: 'reservation', what: 'static DHCP rows' }] };
  const { add, remove } = planReservations(want, rows);
  return {
    drifts: [
      ...add.map((r) => ({ area: 'reservation' as const, what: `${r.ip} (${r.name})`, want: r.mac, have: rows.find((row) => row.ip === r.ip)?.mac ?? 'absent' })),
      ...remove
        .filter((row) => !add.some((r) => r.ip === row.ip))
        .map((row) => ({ area: 'reservation' as const, what: `${row.ip} row`, want: 'removed (its MAC is reserved elsewhere)', have: row.mac })),
    ],
    unverifiable: [],
  };
};

export const merge = (...parts: readonly Comparison[]): Comparison => ({
  drifts: parts.flatMap((p) => p.drifts),
  unverifiable: parts.flatMap((p) => p.unverifiable),
});

// ---------------------------------------------------------------- writes -----------------------------------

export type PayloadError =
  | Readonly<{ kind: 'not-the-main-ssid'; band: Band; index: unknown; label: unknown; main: unknown }>
  | Readonly<{ kind: 'channel-not-offered'; band: Band; channel: number; width: Width; offered: readonly string[] }>
  | Readonly<{ kind: 'empty-psk'; band: Band }>;

/**
 * The General-page PUT for one band's main SSID: the desired SSID, security, PSK, channel and width, One SSID
 * off, and every other field as the router has it. Refuses an entry that is not that band's main SSID and a
 * channel the router does not offer at that width.
 */
export const buildBandPayload = (router: Router, band: Band, psk: string, current: Json): Result<Json, PayloadError> => {
  if (current.Index !== MAIN_INDEX[band] || current.band !== BAND_LABEL[band] || current.MainSSID !== true) {
    return err({ kind: 'not-the-main-ssid', band, index: current.Index, label: current.band, main: current.MainSSID });
  }
  if (psk === '') return err({ kind: 'empty-psk', band });
  const want = router.wifi[band];
  const offered = (str(current[OFFERED_FIELD[want.width]]) ?? '').split(',').filter((c) => c !== '');
  if (!offered.includes(String(want.channel))) {
    return err({ kind: 'channel-not-offered', band, channel: want.channel, width: want.width, offered });
  }
  const common: Json = {
    oneSsidEnable: false,
    Index: MAIN_INDEX[band],
    wlEnable: true,
    X_ZYXEL_Multicast_Fwd: current.X_ZYXEL_Multicast_Fwd,
    SSID: want.ssid,
    upRate: current.upRate,
    downRate: current.downRate,
    MaxAssociatedDevices: current.MaxAssociatedDevices,
    wlHide: false,
    secMode: 255,
    wpaMode: WPA_MODE[router.model][want.security],
    AutoGenPSK: false,
    psk_value: psk,
    encryp: 'aes',
    RekeyingInterval: current.RekeyingInterval,
    X_ZYXEL_Preauth: current.X_ZYXEL_Preauth,
    X_ZYXEL_ReauthInterval: current.X_ZYXEL_ReauthInterval,
    RadiusServerIPAddr: current.RadiusServerIPAddr,
    RadiusServerPort: current.RadiusServerPort,
    RadiusSecret: current.RadiusSecret,
    div_wifiAdvance: true,
    channel: String(want.channel),
    bandwidth: String(want.width),
    extcha: '0',
    subnetObjAction: '',
    div_wifiSubnet: false,
  };
  switch (router.model) {
    case 'NR5111':
      return ok({ ...common, mlo_change: false });
    case 'EX3600-T0': {
      const sameChannel = current.AutoChannelEnable === false && String(current.channel) === String(want.channel);
      return ok({
        ...common,
        oneSsidEnable_ori: current.oneSsidEnable_ori,
        wlpmf: current.wlpmf,
        RadiusAccountingPort: current.RadiusAccountingPort,
        channel_changed: sameChannel ? 0 : 1,
      });
    }
    default:
      return assertNever(router.model);
  }
};

/** The Static DHCP page's add row. */
export const reservationPayload = (r: Reservation): Json => ({ Enable: true, MACAddr: r.mac, IPAddr: r.ip, BrWan: 'Default' });

const SECRET_FIELDS: ReadonlySet<string> = new Set(['psk_value', 'RadiusSecret', 'PskDisplay', 'AutoGenPSKValue', 'CurrentPSKValue']);
export const maskSecrets = (o: Json): Json =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SECRET_FIELDS.has(k) ? '[hidden]' : v]));

// ---------------------------------------------------------------- wording ----------------------------------

export const describeParseError = (e: ParseError): string => `routers.json: ${e.path}: ${e.problem}`;

export const describePayloadError = (e: PayloadError): string => {
  switch (e.kind) {
    case 'not-the-main-ssid':
      return `refusing ${e.band}: entry Index ${String(e.index)} (${String(e.label)}, main ${String(e.main)}) is not that band's main SSID`;
    case 'channel-not-offered':
      return `refusing ${e.band}: channel ${e.channel} is not offered at ${e.width} MHz (offered: ${e.offered.join(' ')})`;
    case 'empty-psk':
      return `refusing ${e.band}: the PSK from the environment is empty`;
    default:
      return assertNever(e);
  }
};

export const describeComparison = (routerId: string, c: Comparison): string => {
  const lines = [
    ...c.drifts.map((d) => `DRIFT ${routerId} ${d.area}: ${d.what}: want ${d.want}, router has ${d.have}`),
    ...c.unverifiable.map((u) => `UNVERIFIED ${routerId} ${u.area}: ${u.what} is not in the router's reply`),
  ];
  return lines.length > 0 ? lines.join('\n') : `IN SYNC ${routerId}`;
};
