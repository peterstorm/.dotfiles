// Keep both home routers on the settings declared in scripts/network/routers.json: the SSIDs, PSKs, fixed
// channels and widths of each band's main SSID, the DHCP reservations, and (compared only) the LAN block.
//
//   check [<router>]          compare; no router named: every router that answers (only one is ever present).
//                             exit 0 in sync, 1 drift, 2 error or no router reachable. Read-only.
//   plan <router>             what apply would send, secrets masked. Read-only.
//   apply <router>            reservations first, then 2.4 GHz, then 5 GHz, one band at a time; each band's
//                             write restarts that radio (~40 s), and apply waits for it and verifies.
//   fetch <router> </path>    print a page from the router, e.g. its UI code, to verify a field mapping.
//
// Secrets come from the environment, named in routers.json (login.userEnv/passwordEnv, wifi.*.pskEnv), never
// argv. machines/desktop/router-state.nix runs `check` hourly on the desktop and shows how to run `apply`
// there; from a checkout: scripts/network/router-state.sh <mode> <router> (decrypts sops into the environment).
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // both routers serve a self-signed certificate
import { readFileSync } from 'node:fs';
import {
  BANDS,
  type Band,
  type Comparison,
  type Router,
  assertNever,
  buildBandPayload,
  describeComparison,
  describeParseError,
  describePayloadError,
  diffBand,
  diffLan,
  diffReservations,
  mainEntry,
  maskSecrets,
  merge,
  parseDesired,
  planReservations,
  reservationPayload,
  reservationRows,
  wlanEntries,
} from './core.ts';
import { type Dal, connect, reachable, reportedModel } from './dal.ts';

export type Secrets = Readonly<{ user: string; password: string; psk: Readonly<Record<Band, string>> }>;
export type Connect = () => Promise<Dal>;
export type Log = (line: string) => void;

/** Everything the router reports, compared with the desired state. */
export const compareRouter = async (router: Router, dal: Dal, psk: Secrets['psk']): Promise<Comparison> => {
  const entries = wlanEntries(await dal.get('wlan'));
  return merge(
    ...BANDS.map((band) => diffBand(band, router.wifi[band], psk[band], mainEntry(entries, band))),
    diffLan(router.lan, await dal.get('lan')),
    diffReservations(router.reservations, reservationRows(await dal.get('static_dhcp'))),
  );
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type ApplyOptions = Readonly<{ pollMs: number; deadlineMs: number; wait: (ms: number) => Promise<void> }>;
const LIVE: ApplyOptions = { pollMs: 8_000, deadlineMs: 240_000, wait: sleep };

const applyReservations = async (router: Router, session: Connect, log: Log): Promise<boolean> => {
  const dal = await session();
  const rows = reservationRows(await dal.get('static_dhcp'));
  if (rows === undefined) {
    log(`reservations: the router's static_dhcp reply has no rows I can read; not touching them`);
    return false;
  }
  const { add, remove } = planReservations(router.reservations, rows);
  if (add.length === 0) {
    log('reservations: in sync');
    return true;
  }
  for (const row of remove) {
    log(`reservations: removing row ${row.index} (${row.mac} -> ${row.ip})`);
    await dal.remove('static_dhcp', row.index);
  }
  for (const r of add) {
    log(`reservations: adding ${r.mac} -> ${r.ip} (${r.name})`);
    const reply = await dal.write('POST', 'static_dhcp', reservationPayload(r));
    if (reply.result !== 'ZCFG_SUCCESS') log(`reservations: router answered ${String(reply.result)} ${String(reply.ReplyMsg ?? '')}`);
  }
  const after = diffReservations(router.reservations, reservationRows(await (await session()).get('static_dhcp')));
  log(describeComparison(`${router.id} reservations`, after));
  return after.drifts.length === 0 && after.unverifiable.length === 0;
};

const applyBand = async (router: Router, band: Band, psk: string, session: Connect, log: Log, opts: ApplyOptions): Promise<boolean> => {
  const dal = await session();
  const before = mainEntry(wlanEntries(await dal.get('wlan')), band);
  const drift = diffBand(band, router.wifi[band], psk, before);
  if (drift.drifts.length === 0) {
    log(`${band}: in sync`);
    return true;
  }
  if (before === undefined) {
    log(`${band}: the router has no main SSID entry; refusing`);
    return false;
  }
  const payload = buildBandPayload(router, band, psk, before);
  if (!payload.ok) {
    log(describePayloadError(payload.error));
    return false;
  }
  log(describeComparison(`${router.id} ${band}`, drift));
  log(`${band}: writing (the radio restarts; clients on it drop for ~40 s)`);
  try {
    const reply = await dal.write('PUT', 'wlan', payload.value);
    log(`${band}: router answered ${String(reply.result)}`);
  } catch (e) {
    log(`${band}: connection dropped during the write, as a radio restart does (${String(e).slice(0, 80)})`);
  }
  for (let waited = 0; waited < opts.deadlineMs; waited += opts.pollMs) {
    await opts.wait(opts.pollMs);
    try {
      const after = diffBand(band, router.wifi[band], psk, mainEntry(wlanEntries(await (await session()).get('wlan')), band));
      if (after.drifts.length === 0) {
        log(`${band}: APPLIED`);
        return true;
      }
      log(`${band}: not there yet: ${after.drifts.map((d) => `${d.what}=${d.have}`).join(', ')}`);
    } catch (e) {
      log(`${band}: waiting for the router (${String(e).slice(0, 60)})`);
    }
  }
  log(`${band}: NOT APPLIED within ${opts.deadlineMs / 1000} s`);
  return false;
};

/** Reservations, then each band in turn; never two radios at once, so one band always carries the clients. */
export const applyRouter = async (router: Router, session: Connect, secrets: Secrets, log: Log, opts: ApplyOptions = LIVE): Promise<boolean> => {
  let all = await applyReservations(router, session, log);
  for (const band of BANDS) all = (await applyBand(router, band, secrets.psk[band], session, log, opts)) && all;
  return all;
};

// ---------------------------------------------------------------- command line --------------------------------

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};
const secretsFor = (router: Router): Secrets => ({
  user: env(router.login.userEnv),
  password: env(router.login.passwordEnv),
  psk: { '2g': env(router.wifi['2g'].pskEnv), '5g': env(router.wifi['5g'].pskEnv) },
});

const loadDesired = (): readonly Router[] => {
  const path = process.env.ROUTERS_JSON ?? new URL('../routers.json', import.meta.url).pathname;
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const parsed = parseDesired(raw);
  if (!parsed.ok) throw new Error(describeParseError(parsed.error));
  return parsed.value;
};

const sessionFor = async (router: Router, secrets: Secrets): Promise<Connect> => {
  const model = await reportedModel(router.host);
  if (model !== undefined && model !== router.model) {
    throw new Error(`${router.host} says it is a ${model}, but routers.json describes ${router.id} as a ${router.model}; refusing`);
  }
  return () => connect(router.transport, { host: router.host, user: secrets.user, password: secrets.password });
};

const named = (routers: readonly Router[], id: string | undefined): Router => {
  const router = routers.find((r) => r.id === id);
  if (router === undefined) throw new Error(`unknown router ${String(id)}; routers.json has: ${routers.map((r) => r.id).join(', ')}`);
  return router;
};

const out: Log = (line) => process.stdout.write(`${line}\n`);

const check = async (routers: readonly Router[], id: string | undefined): Promise<number> => {
  const targets = id === undefined ? (await Promise.all(routers.map(async (r) => ((await reachable(r.host)) ? [r] : [])))).flat() : [named(routers, id)];
  if (targets.length === 0) {
    out(`no router answers (${routers.map((r) => `${r.id} ${r.host}`).join(', ')})`);
    return 2;
  }
  let drifted = false;
  for (const router of targets) {
    const secrets = secretsFor(router);
    const comparison = await compareRouter(router, await (await sessionFor(router, secrets))(), secrets.psk);
    out(describeComparison(router.id, comparison));
    drifted ||= comparison.drifts.length > 0;
  }
  return drifted ? 1 : 0;
};

const plan = async (router: Router): Promise<number> => {
  const secrets = secretsFor(router);
  const dal = await (await sessionFor(router, secrets))();
  out(describeComparison(router.id, await compareRouter(router, dal, secrets.psk)));
  const rows = reservationRows(await dal.get('static_dhcp'));
  if (rows !== undefined) {
    const { add, remove } = planReservations(router.reservations, rows);
    for (const row of remove) out(`would DELETE static_dhcp row ${row.index} (${row.mac} -> ${row.ip})`);
    for (const r of add) out(`would POST static_dhcp ${JSON.stringify(reservationPayload(r))}`);
  }
  const entries = wlanEntries(await dal.get('wlan'));
  for (const band of BANDS) {
    const entry = mainEntry(entries, band);
    if (entry === undefined || diffBand(band, router.wifi[band], secrets.psk[band], entry).drifts.length === 0) continue;
    const payload = buildBandPayload(router, band, secrets.psk[band], entry);
    out(payload.ok ? `would PUT wlan ${band}: ${JSON.stringify(maskSecrets(payload.value))}` : describePayloadError(payload.error));
  }
  return 0;
};

const apply = async (router: Router): Promise<number> => {
  const secrets = secretsFor(router);
  return (await applyRouter(router, await sessionFor(router, secrets), secrets, out)) ? 0 : 1;
};

const fetchPage = async (router: Router, path: string | undefined): Promise<number> => {
  if (path === undefined || !path.startsWith('/')) throw new Error('usage: fetch <router> </path>');
  const secrets = secretsFor(router);
  process.stdout.write(await (await (await sessionFor(router, secrets))()).fetchPath(path));
  return 0;
};

type Mode = 'check' | 'plan' | 'apply' | 'fetch';
const MODES: readonly Mode[] = ['check', 'plan', 'apply', 'fetch'];
const parseMode = (raw: string | undefined): Mode => {
  const mode = MODES.find((m) => m === raw);
  if (mode === undefined) throw new Error('usage: check [<router>] | plan <router> | apply <router> | fetch <router> </path>');
  return mode;
};

const run = async (argv: readonly string[]): Promise<number> => {
  const [rawMode, id, extra] = argv;
  const mode = parseMode(rawMode);
  const routers = loadDesired();
  switch (mode) {
    case 'check':
      return check(routers, id);
    case 'plan':
      return plan(named(routers, id));
    case 'apply':
      return apply(named(routers, id));
    case 'fetch':
      return fetchPage(named(routers, id), extra);
    default:
      return assertNever(mode);
  }
};

if (import.meta.main) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(2);
    },
  );
}
