// Keep the home routers on the settings declared in scripts/network/routers.json: the shared address plan (LAN
// block and DHCP reservations), and each router's SSIDs, PSKs, fixed channels and widths.
//
// The routers are never on at the same time and both serve the same plan, so whichever is on answers at the
// plan's router address; the model it reports says which one it is. Every mode that logs in refuses a router
// that names no model, or names one routers.json does not describe.
//
//   check [<router>]          compare whichever router answers (and, if named, insist it is that one).
//                             exit 0 in sync, 1 drift, 3 unverified (a field the reply lacked), 2 error or no
//                             router answering. Read-only.
//   plan <router>             what apply would send, secrets masked. Read-only.
//   apply <router>            reservations first, then 2.4 GHz, then 5 GHz, one band at a time; each band's
//                             write restarts that radio (~40 s), and apply waits for it and verifies. The LAN
//                             block is compared only: moving a router's address is `renumber`.
//   renumber <router> <origin> [--dry-run]
//                             the cutover: move a router answering at <origin> (e.g. https://192.168.1.1) onto
//                             the plan's address and pool, then wait for it there. Run from a DHCP client
//                             behind that router, then `apply` for the reservations.
//   fetch <router> </path>    print a page from the router, e.g. its UI code, to verify a field mapping.
//   secrets                   print where each secret is sealed: "<ENV> <sops file> <key>" (no values).
//
// Secrets come from the environment, named in routers.json, never argv. the homelab no longer runs
// `check` on a timer (removed); run it by hand from a checkout: scripts/network/router-state.sh <mode> ... (decrypts sops into
// the environment).
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // both routers serve a self-signed certificate
import { readFileSync } from 'node:fs';
import {
  BANDS,
  type Band,
  type Comparison,
  type Desired,
  type Router,
  type Verdict,
  assertNever,
  buildBandPayload,
  buildLanPayload,
  describeComparison,
  describeIdentifyError,
  describeParseError,
  describePayloadError,
  diffBand,
  diffLan,
  diffReservations,
  identify,
  lanObject,
  mainEntry,
  maskSecrets,
  merge,
  parseDesired,
  planReservations,
  reservationPayload,
  reservationRows,
  verdictOf,
  wlanEntries,
} from './core.ts';
import { type Dal, type Probe, connect, probe } from './dal.ts';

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

/**
 * One router login at a time: reused for every request until one fails (a radio restart, an expired session),
 * then the next request logs in again. `end` logs out, so no run leaves a session holding one of the
 * firmware's few login slots.
 */
export type Session = Readonly<{ use: <T>(f: (dal: Dal) => Promise<T>) => Promise<T>; end: () => Promise<void> }>;

export const keepSession = (open: Connect, log: Log): Session => {
  let live: Dal | undefined;
  return {
    use: async (f) => {
      live ??= await open();
      const dal = live;
      try {
        return await f(dal);
      } catch (e) {
        if (live === dal) live = undefined; // dead: the router drops it on its own when it idles out
        throw e;
      }
    },
    end: async () => {
      const dal = live;
      live = undefined;
      if (dal === undefined) return;
      try {
        await dal.close();
      } catch (e) {
        log(`logout failed; the router ends the session when it idles out (${String(e).slice(0, 80)})`);
      }
    },
  };
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type WaitOptions = Readonly<{ pollMs: number; deadlineMs: number; wait: (ms: number) => Promise<void> }>;
const LIVE: WaitOptions = { pollMs: 8_000, deadlineMs: 240_000, wait: sleep };

const applyReservations = async (router: Router, session: Session, log: Log): Promise<boolean> => {
  const rows = reservationRows(await session.use((dal) => dal.get('static_dhcp')));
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
    await session.use((dal) => dal.remove('static_dhcp', row.index));
  }
  for (const r of add) {
    log(`reservations: adding ${r.mac} -> ${r.ip} (${r.name})`);
    const reply = await session.use((dal) => dal.write('POST', 'static_dhcp', reservationPayload(r)));
    if (reply.result !== 'ZCFG_SUCCESS') log(`reservations: router answered ${String(reply.result)} ${String(reply.ReplyMsg ?? '')}`);
  }
  const after = diffReservations(router.reservations, reservationRows(await session.use((dal) => dal.get('static_dhcp'))));
  log(describeComparison(`${router.id} reservations`, after));
  return verdictOf(after) === 'in-sync';
};

const applyBand = async (router: Router, band: Band, psk: string, session: Session, log: Log, opts: WaitOptions): Promise<boolean> => {
  const before = mainEntry(wlanEntries(await session.use((dal) => dal.get('wlan'))), band);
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
    const reply = await session.use((dal) => dal.write('PUT', 'wlan', payload.value));
    log(`${band}: router answered ${String(reply.result)}`);
  } catch (e) {
    log(`${band}: connection dropped during the write, as a radio restart does (${String(e).slice(0, 80)})`);
  }
  for (let waited = 0; waited < opts.deadlineMs; waited += opts.pollMs) {
    await opts.wait(opts.pollMs);
    try {
      const after = diffBand(band, router.wifi[band], psk, mainEntry(wlanEntries(await session.use((dal) => dal.get('wlan'))), band));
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
export const applyRouter = async (router: Router, open: Connect, secrets: Secrets, log: Log, opts: WaitOptions = LIVE): Promise<boolean> => {
  const session = keepSession(open, log);
  try {
    let all = await applyReservations(router, session, log);
    for (const band of BANDS) all = (await applyBand(router, band, secrets.psk[band], session, log, opts)) && all;
    return all;
  } finally {
    await session.end();
  }
};

export type RenumberPorts = Readonly<{ probe: (origin: string) => Promise<Probe>; open: (origin: string) => Promise<Dal> }>;

/**
 * The cutover: the router answering at `from` gets the plan's LAN block (address and pool in one write, as its
 * own page sends it), then is waited for at the plan's address until it reports the plan there. The write moves
 * the router, so the old session dies with it; it is not logged out.
 */
export const renumberRouter = async (
  desired: Desired,
  router: Router,
  from: string,
  ports: RenumberPorts,
  log: Log,
  dryRun: boolean,
  opts: WaitOptions = LIVE,
): Promise<boolean> => {
  const found = await ports.probe(from);
  if (found.kind === 'absent') {
    log(`nothing answers at ${from} (${found.why})`);
    return false;
  }
  const who = identify(desired.routers, from, found.model, router.id);
  if (!who.ok) {
    log(describeIdentifyError(who.error));
    return false;
  }
  const old = keepSession(() => ports.open(from), log);
  let moved = false; // once the write is sent the router moves, and the old session dies with it
  try {
    const lanReply = await old.use((dal) => dal.get('lan'));
    if (verdictOf(diffLan(router.lan, lanReply)) === 'in-sync') {
      log(`${router.id} already serves the plan at ${from}`);
      return true;
    }
    const payload = buildLanPayload(router.lan, lanObject(lanReply));
    if (!payload.ok) {
      log(describePayloadError(payload.error));
      return false;
    }
    log(`${dryRun ? 'would PUT' : 'PUT'} lan at ${from}: ${JSON.stringify(payload.value)}`);
    if (dryRun) return true;
    moved = true;
    try {
      const reply = await old.use((dal) => dal.write('PUT', 'lan', payload.value));
      log(`lan: router answered ${String(reply.result)}`);
    } catch (e) {
      log(`lan: connection dropped during the write, as moving the router's address does (${String(e).slice(0, 80)})`);
    }
  } finally {
    if (!moved) await old.end();
  }
  for (let waited = 0; waited < opts.deadlineMs; waited += opts.pollMs) {
    await opts.wait(opts.pollMs);
    const there = await ports.probe(desired.origin);
    if (there.kind === 'absent') {
      log(`waiting for ${desired.origin} (${there.why}); a DHCP client keeps its old address until it renews: \`nmcli device reapply <device>\``);
      continue;
    }
    const moved = identify(desired.routers, desired.origin, there.model, router.id);
    if (!moved.ok) {
      log(describeIdentifyError(moved.error));
      return false;
    }
    const fresh = keepSession(() => ports.open(desired.origin), log);
    try {
      const lan = diffLan(router.lan, await fresh.use((dal) => dal.get('lan')));
      if (verdictOf(lan) === 'in-sync') {
        log(`RENUMBERED ${router.id}: ${desired.origin}, pool ${router.lan.dhcpMin}-${router.lan.dhcpMax}. Next: apply ${router.id}`);
        return true;
      }
      log(describeComparison(router.id, lan));
    } catch (e) {
      log(`waiting for ${router.id} at ${desired.origin} (${String(e).slice(0, 60)})`);
    } finally {
      await fresh.end();
    }
  }
  log(`NOT RENUMBERED within ${opts.deadlineMs / 1000} s`);
  return false;
};

/** check's exit status: each verdict its own, so the journal and the alert say which. */
export const exitCodeOf = (verdict: Verdict): number => {
  switch (verdict) {
    case 'in-sync':
      return 0;
    case 'drift':
      return 1;
    case 'unverified':
      return 3;
    default:
      return assertNever(verdict);
  }
};

// ---------------------------------------------------------------- command line --------------------------------

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '')
    throw new Error(`${name} is not set (routers.json \`secrets\` names its sops key; the homelab passes on only keys sealed in secrets/hosts/homelab/)`);
  return value;
};
const secretsFor = (router: Router): Secrets => ({
  user: env(router.login.userEnv),
  password: env(router.login.passwordEnv),
  psk: { '2g': env(router.wifi['2g'].pskEnv), '5g': env(router.wifi['5g'].pskEnv) },
});

const loadDesired = (): Desired => {
  const path = process.env.ROUTERS_JSON ?? new URL('../routers.json', import.meta.url).pathname;
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const parsed = parseDesired(raw);
  if (!parsed.ok) throw new Error(describeParseError(parsed.error));
  return parsed.value;
};

const known = (desired: Desired, id: string | undefined): Router => {
  const router = desired.routers.find((r) => r.id === id);
  if (router === undefined) throw new Error(`unknown router ${String(id)}; routers.json has: ${desired.routers.map((r) => r.id).join(', ')}`);
  return router;
};

const opener = (router: Router, secrets: Secrets) => (origin: string): Promise<Dal> =>
  connect(router.transport, { origin, user: secrets.user, password: secrets.password });

/** The router on now: whatever answers at the plan's address, identified by its model (and, if named, that one). */
const onNow = async (desired: Desired, named: string | undefined): Promise<Router | undefined> => {
  const found = await probe(desired.origin);
  if (found.kind === 'absent') return undefined;
  const who = identify(desired.routers, desired.origin, found.model, named);
  if (!who.ok) throw new Error(describeIdentifyError(who.error));
  return who.value;
};

const out: Log = (line) => process.stdout.write(`${line}\n`);

/** One logged-in session on the router at the plan's address for `f`, logged out afterwards whatever happens. */
const withRouter = async <T>(desired: Desired, router: Router, f: (dal: Dal, secrets: Secrets) => Promise<T>): Promise<T> => {
  const secrets = secretsFor(router);
  const session = keepSession(() => opener(router, secrets)(desired.origin), out);
  try {
    return await session.use((dal) => f(dal, secrets));
  } finally {
    await session.end();
  }
};

const check = async (desired: Desired, named: string | undefined): Promise<number> => {
  if (named !== undefined) known(desired, named);
  const router = await onNow(desired, named);
  if (router === undefined) {
    out(`no router answers at ${desired.origin}`);
    return 2;
  }
  return withRouter(desired, router, async (dal, secrets) => {
    const comparison = await compareRouter(router, dal, secrets.psk);
    out(describeComparison(router.id, comparison));
    return exitCodeOf(verdictOf(comparison));
  });
};

/** The named router, which must be the one answering now. */
const present = async (desired: Desired, id: string | undefined): Promise<Router> => {
  const router = known(desired, id);
  if ((await onNow(desired, router.id)) === undefined) throw new Error(`no router answers at ${desired.origin}`);
  return router;
};

const plan = async (desired: Desired, id: string | undefined): Promise<number> => {
  const router = await present(desired, id);
  return withRouter(desired, router, async (dal, secrets) => {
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
  });
};

const apply = async (desired: Desired, id: string | undefined): Promise<number> => {
  const router = await present(desired, id);
  const secrets = secretsFor(router);
  return (await applyRouter(router, () => opener(router, secrets)(desired.origin), secrets, out)) ? 0 : 1;
};

const renumber = async (desired: Desired, id: string | undefined, from: string | undefined, flag: string | undefined): Promise<number> => {
  const router = known(desired, id);
  if (from === undefined || !/^https:\/\/[^/]+$/.test(from) || (flag !== undefined && flag !== '--dry-run')) {
    throw new Error('usage: renumber <router> <https://current-address> [--dry-run]');
  }
  const secrets = secretsFor(router);
  return (await renumberRouter(desired, router, from, { probe, open: opener(router, secrets) }, out, flag === '--dry-run')) ? 0 : 1;
};

const fetchPage = async (desired: Desired, id: string | undefined, path: string | undefined): Promise<number> => {
  if (path === undefined || !path.startsWith('/')) throw new Error('usage: fetch <router> </path>');
  const router = await present(desired, id);
  process.stdout.write(await withRouter(desired, router, (dal) => dal.fetchPath(path)));
  return 0;
};

type Mode = 'check' | 'plan' | 'apply' | 'renumber' | 'fetch' | 'secrets';
const MODES: readonly Mode[] = ['check', 'plan', 'apply', 'renumber', 'fetch', 'secrets'];
const USAGE = 'usage: check [<router>] | plan <router> | apply <router> | renumber <router> <https://current-address> [--dry-run] | fetch <router> </path> | secrets';
const parseMode = (raw: string | undefined): Mode => {
  const mode = MODES.find((m) => m === raw);
  if (mode === undefined) throw new Error(USAGE);
  return mode;
};

const run = async (argv: readonly string[]): Promise<number> => {
  const [rawMode, id, extra, flag] = argv;
  const mode = parseMode(rawMode);
  const desired = loadDesired();
  switch (mode) {
    case 'check':
      return check(desired, id);
    case 'plan':
      return plan(desired, id);
    case 'apply':
      return apply(desired, id);
    case 'renumber':
      return renumber(desired, id, extra, flag);
    case 'fetch':
      return fetchPage(desired, id, extra);
    case 'secrets':
      for (const s of desired.secrets) out(`${s.env} ${s.file} ${s.key}`);
      return 0;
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
