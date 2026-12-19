// Offline tests of scripts/network/router-state: the desired state in routers.json parses and holds its
// invariants, the comparison and the write payloads match each router's own page and its live replies, apply and
// renumber drive a fake router to the desired state with one login at a time, and the secrets routers.json names
// but the homelab has not sealed are exactly the known, pending ones.
// Run: bun test tests/router-state.test.ts   (also a flake check: nix build .#checks.<system>.router-state)
//
// The property tests draw from a seeded generator written here rather than fast-check: the flake check runs in
// the Nix build sandbox, which has bun but no node_modules and no network.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  type Json,
  type Reservation,
  type ReservationRow,
  type Router,
  buildBandPayload,
  buildLanPayload,
  diffBand,
  diffLan,
  diffReservations,
  identify,
  maskSecrets,
  parseDesired,
  planReservations,
  reservationRows,
  verdictOf,
} from '../scripts/network/router-state/core.ts';
import type { Dal, Probe } from '../scripts/network/router-state/dal.ts';
import { applyRouter, compareRouter, exitCodeOf, keepSession, renumberRouter } from '../scripts/network/router-state/main.ts';

const desiredRaw: unknown = JSON.parse(readFileSync(new URL('../scripts/network/routers.json', import.meta.url), 'utf8'));
const parsed = parseDesired(desiredRaw);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
const desired = parsed.value;
const byId = (id: string): Router => {
  const r = desired.routers.find((x) => x.id === id);
  if (r === undefined) throw new Error(id);
  return r;
};
const nr = byId('3bredband');
const ex = byId('freebritney');
const PSK = { '2g': 'britney-psk', '5g': 'bredband-psk' } as const;
const EX_PSK = { '2g': 'britney-psk', '5g': 'britney-psk' } as const;

const entry = (over: Json): Json => ({
  Index: 5,
  band: '5GHz',
  MainSSID: true,
  wlEnable: true,
  wlHide: false,
  SSID: '3Bredband-1DD1',
  SecurityMode: 'WPA3-Personal-Transition',
  PskDisplay: 'bredband-psk',
  AutoChannelEnable: false,
  channel: 44,
  bandwidth: '160MHz',
  oneSsidEnable: false,
  RadiusSecret: 'radius-secret',
  PossibleChannels: '36,40,44,48,52,56,60,64',
  X_ZYXEL_AC80_Channels: '36,40,44,48,52,56,60,64',
  X_ZYXEL_AX160_Channels: '36,40,44,48,52,56,60,64',
  ...over,
});
const twoG = (over: Json = {}): Json =>
  entry({ Index: 1, band: '2.4GHz', SSID: 'FreeBritney', SecurityMode: 'WPA2-Personal', PskDisplay: 'britney-psk', channel: 1, bandwidth: '20MHz', PossibleChannels: '1,2,3,4,5,6,7,8,9,10,11,12,13', ...over });

// ---- the EX3600-T0's own replies, read from the router on 2026-12-18 (PSKs replaced by the fixture PSK) ----

const EX_LIVE_2G: Json = {
  Index: 1, band: '2.4GHz', MainSSID: true, wlEnable: true, wlHide: false, SSID: 'FreeBritney', SecurityMode: 'WPA2-Personal',
  AutoChannelEnable: false, channel: 1, bandwidth: '20MHz', extcha: 1, oneSsidEnable: false, oneSsidEnable_ori: false,
  wlpmf: 'capable', encryp: 'aes', PossibleChannels: '1,2,3,4,5,6,7,8,9,10,11,12,13', X_ZYXEL_AC80_Channels: '',
  X_ZYXEL_AX160_Channels: '', PskDisplay: 'britney-psk',
};
const EX_LIVE_5G: Json = {
  Index: 5, band: '5GHz', MainSSID: true, wlEnable: true, wlHide: false, SSID: 'FreeBritney5GHz', SecurityMode: 'WPA2-Personal',
  AutoChannelEnable: false, channel: 36, bandwidth: '80MHz', extcha: 0, oneSsidEnable: false, oneSsidEnable_ori: false,
  wlpmf: 'capable', encryp: 'aes', PossibleChannels: '36,40,44,48,52,56,60,64,100,104,108,112,116,132,136,140',
  X_ZYXEL_AC80_Channels: '36,40,44,48,52,56,60,64,100,104,108,112', X_ZYXEL_AX160_Channels: '36,40,44,48,52,56,60,64',
  PskDisplay: 'britney-psk',
};
/** The EX3600's static_dhcp objects are the rows themselves (the NR5111 nests them in StaticDHCPList). */
const EX_LIVE_ROWS: Json[] = [
  { Index: 1, BrWan: 'Default', Enable: true, MACAddr: '58:47:CA:70:8E:B1', IPAddr: '192.168.0.28' },
  { Index: 2, BrWan: 'Default', Enable: true, MACAddr: 'AC:F2:3C:25:E5:9F', IPAddr: '192.168.0.80' },
  { Index: 3, BrWan: 'Default', Enable: true, MACAddr: '10:6F:D9:AF:20:73', IPAddr: '192.168.0.29' },
  { Index: 4, BrWan: 'Default', Enable: true, MACAddr: '90:70:69:6E:53:AC', IPAddr: '192.168.0.58' },
];
const EX_LIVE_LAN: Json = {
  Name: 'Default', IPAddress: '192.168.0.1', SubnetMask: '255.255.255.0', DHCPType: 'DHCPServer', EnableDHCP: true,
  DHCP_MinAddress: '192.168.0.2', DHCP_MaxAddress: '192.168.0.239', DHCP_AutoReserveLanIp: false, DHCP_LeaseTime: 86400,
  DNS_Type: 'DNSProxy', IGMPSnoopingMode: 'Blocking', IPv6_LanEnable: true,
};

describe('routers.json', () => {
  test('describes both routers, behind one address', () => {
    expect(desired.routers.map((r) => r.id).sort()).toEqual(['3bredband', 'freebritney']);
    expect(desired.origin).toBe('https://192.168.0.1');
  });
  test('both routers serve the one address plan the homelab, Cilium and the desktop are built on', () => {
    for (const r of [nr, ex]) {
      expect(r.lan).toEqual({ ipAddress: '192.168.0.1', dhcpMin: '192.168.0.2', dhcpMax: '192.168.0.239' });
      expect(r.reservations.map((x) => x.ip)).toEqual(['192.168.0.28', '192.168.0.29', '192.168.0.80', '192.168.0.58']);
    }
  });
  test('both routers broadcast FreeBritney on 2.4 GHz with one PSK, so the plug and every fallback join either', () => {
    expect(nr.wifi['2g'].ssid).toBe('FreeBritney');
    expect(ex.wifi['2g'].ssid).toBe('FreeBritney');
    expect(nr.wifi['2g'].pskEnv).toBe(ex.wifi['2g'].pskEnv);
  });

  // A mutable copy of our own fixture, typed only as deep as the mutations below reach.
  type Editable = {
    addressPlan: { lan: Record<string, unknown>; reservations: unknown[] };
    secrets: Record<string, unknown>;
    routers: Record<string, { model: string; wifi: Record<string, Record<string, unknown>> }>;
  };
  const accepts = (f: (r: Editable) => void): boolean => {
    const copy = structuredClone(desiredRaw) as Editable;
    f(copy);
    return parseDesired(copy).ok;
  };
  test('accepts itself', () => expect(accepts(() => {})).toBe(true));
  test.each<[string, (r: Editable) => void]>([
    ['Auto (channel 0)', (r) => { r.routers['3bredband']!.wifi['5g']!.channel = 0; }],
    ['40 MHz on 2.4 GHz', (r) => { r.routers['3bredband']!.wifi['2g']!.bandwidth = 40; }],
    ['WPA3 on the EX3600 (no verified write mapping)', (r) => { r.routers.freebritney!.wifi['5g']!.security = 'WPA3-Personal-Transition'; }],
    ['a reserved IP twice', (r) => { r.addressPlan.reservations.push({ mac: '00:11:22:33:44:55', ip: '192.168.0.28', name: 'dup' }); }],
    ['a reservation outside the LAN', (r) => { r.addressPlan.reservations.push({ mac: '00:11:22:33:44:55', ip: '192.168.1.98', name: 'old plan' }); }],
    ["a reservation on the router's own address", (r) => { r.addressPlan.reservations.push({ mac: '00:11:22:33:44:55', ip: '192.168.0.1', name: 'x' }); }],
    ['an address that is not IPv4', (r) => { r.addressPlan.lan.ipAddress = '192.168.0.256'; }],
    ["the router's address inside the pool", (r) => { r.addressPlan.lan.dhcpMin = '192.168.0.1'; }],
    ['a pool that runs backwards', (r) => { r.addressPlan.lan.dhcpMin = '192.168.0.240'; }],
    ['a pool in another /24', (r) => { r.addressPlan.lan.dhcpMax = '192.168.1.239'; }],
    ['a router secret with no sealed source', (r) => { delete r.secrets.BREDBAND_PSK; }],
    ['two routers of one model (one address, so the model must tell them apart)', (r) => { r.routers.freebritney!.model = 'NR5111'; r.routers.freebritney!.wifi['5g']!.security = 'WPA2-Personal'; }],
  ])('rejects %s', (_, f) => expect(accepts(f)).toBe(false));
});

describe('identify: whichever router answers, by the model it reports', () => {
  test('each model names its router', () => {
    expect(identify(desired.routers, desired.origin, 'EX3600-T0')).toEqual({ ok: true, value: ex });
    expect(identify(desired.routers, desired.origin, 'NR5111')).toEqual({ ok: true, value: nr });
  });
  test('a router that names no model gets no login', () => {
    expect(identify(desired.routers, desired.origin, undefined)).toMatchObject({ ok: false, error: { kind: 'model-unreported' } });
  });
  test('a model routers.json does not describe is refused', () => {
    expect(identify(desired.routers, desired.origin, 'VMG8825-T50')).toMatchObject({ ok: false, error: { kind: 'model-unknown', model: 'VMG8825-T50' } });
  });
  test('a named router must be the one answering', () => {
    expect(identify(desired.routers, desired.origin, 'EX3600-T0', 'freebritney').ok).toBe(true);
    expect(identify(desired.routers, desired.origin, 'EX3600-T0', '3bredband')).toMatchObject({ ok: false, error: { kind: 'not-the-named-router' } });
  });
});

describe('verdict and exit status', () => {
  const drift = { area: 'wifi' as const, what: 'x', want: 'a', have: 'b' };
  const unverified = { area: 'wifi' as const, what: 'y' };
  test.each([
    [[], [], 'in-sync', 0],
    [[drift], [], 'drift', 1],
    [[], [unverified], 'unverified', 3],
    [[drift], [unverified], 'drift', 1],
  ] as const)('%j drifts, %j unverified -> %s, exit %d', (drifts, unverifiable, verdict, code) => {
    expect(verdictOf({ drifts, unverifiable })).toBe(verdict);
    expect(exitCodeOf(verdictOf({ drifts, unverifiable }))).toBe(code);
  });
  test('an unreadable reply is never a pass: a firmware that drops a field fails the hourly check', () => {
    expect(exitCodeOf(verdictOf(diffBand('2g', ex.wifi['2g'], 'britney-psk', { ...EX_LIVE_2G, PskDisplay: undefined })))).toBe(3);
  });
});

describe('diffBand', () => {
  test('a router as desired is in sync', () => {
    expect(diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({})).drifts).toEqual([]);
  });
  test("the EX3600's live entries are in sync with routers.json", () => {
    expect(verdictOf(diffBand('2g', ex.wifi['2g'], EX_PSK['2g'], EX_LIVE_2G))).toBe('in-sync');
    expect(verdictOf(diffBand('5g', ex.wifi['5g'], EX_PSK['5g'], EX_LIVE_5G))).toBe('in-sync');
  });
  test('Auto on the desired channel is still drift: Auto can move it', () => {
    expect(diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({ AutoChannelEnable: true })).drifts.map((d) => d.what)).toEqual(['5g Auto channel']);
  });
  test('a PSK difference is reported without the PSK', () => {
    const d = diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({ PskDisplay: 'something-else' }));
    expect(d.drifts).toEqual([{ area: 'wifi', what: '5g PSK', want: 'matches', have: 'differs' }]);
    expect(JSON.stringify(d)).not.toContain('something-else');
    expect(JSON.stringify(d)).not.toContain('bredband-psk');
  });
  test('One SSID on is drift; a firmware without the field is not', () => {
    expect(diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({ oneSsidEnable: true })).drifts.length).toBe(1);
    expect(diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({ oneSsidEnable: undefined })).drifts).toEqual([]);
  });
  test('the post-restart state of 2026-12-18 shows as drift', () => {
    const d = diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({ AutoChannelEnable: true, channel: 52 }));
    expect(d.drifts.map((x) => x.what)).toEqual(['5g Auto channel', '5g channel']);
  });
  test('a missing field is unverified, not drift', () => {
    const d = diffBand('2g', nr.wifi['2g'], PSK['2g'], twoG({ PskDisplay: undefined }));
    expect(d.drifts).toEqual([]);
    expect(d.unverifiable).toEqual([{ area: 'wifi', what: '2g PSK' }]);
  });
});

describe('buildBandPayload', () => {
  test('NR5111 5 GHz: WPA3 transition, the desired radio, One SSID off, everything else carried over', () => {
    const r = buildBandPayload(nr, '5g', PSK['5g'], entry({ AutoChannelEnable: true, channel: 52, MaxAssociatedDevices: 32 }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({ Index: 5, SSID: '3Bredband-1DD1', wpaMode: 'wpa2wpa3psk', secMode: 255, channel: '44', bandwidth: '160', extcha: '0', oneSsidEnable: false, psk_value: 'bredband-psk', MaxAssociatedDevices: 32, mlo_change: false });
    expect('channel_changed' in r.value).toBe(false);
  });
  test('EX3600 5 GHz from its live entry: WPA2, the fields its page sends, channel_changed 0 when already fixed there', () => {
    const r = buildBandPayload(ex, '5g', EX_PSK['5g'], EX_LIVE_5G);
    expect(r.ok && r.value).toMatchObject({ wpaMode: 'wpa2psk', channel: '36', bandwidth: '80', wlpmf: 'capable', oneSsidEnable_ori: false, channel_changed: 0 });
  });
  test('EX3600: channel_changed is 1 when the radio is on Auto or elsewhere', () => {
    const auto = buildBandPayload(ex, '5g', 'p', { ...EX_LIVE_5G, AutoChannelEnable: true });
    expect(auto.ok && auto.value.channel_changed).toBe(1);
    const elsewhere = buildBandPayload(ex, '5g', 'p', { ...EX_LIVE_5G, channel: 104 });
    expect(elsewhere.ok && elsewhere.value.channel_changed).toBe(1);
  });
  test('2.4 GHz is Index 1 at 20 MHz from the 2.4 GHz channel list (the EX3600 offers no 80/160 lists there)', () => {
    const r = buildBandPayload(nr, '2g', PSK['2g'], twoG({ AutoChannelEnable: true, channel: 11, bandwidth: '40MHz' }));
    expect(r.ok && r.value).toMatchObject({ Index: 1, channel: '1', bandwidth: '20', wpaMode: 'wpa2psk', SSID: 'FreeBritney' });
    expect(buildBandPayload(ex, '2g', 'p', EX_LIVE_2G).ok).toBe(true);
  });
  test('refuses a guest SSID, the wrong band, a channel not offered, and an empty PSK', () => {
    expect(buildBandPayload(nr, '5g', 'p', entry({ MainSSID: false })).ok).toBe(false);
    expect(buildBandPayload(nr, '2g', 'p', entry({})).ok).toBe(false);
    expect(buildBandPayload(nr, '5g', 'p', entry({ X_ZYXEL_AX160_Channels: '100,104,108' })).ok).toBe(false);
    expect(buildBandPayload(nr, '5g', '', entry({})).ok).toBe(false);
  });
  test('masking hides every secret', () => {
    const r = buildBandPayload(nr, '5g', PSK['5g'], entry({}));
    const masked = JSON.stringify(r.ok ? maskSecrets(r.value) : {});
    expect(masked).not.toContain('bredband-psk');
    expect(masked).not.toContain('radius-secret');
  });
});

describe('buildLanPayload: the renumber write', () => {
  test("from the EX3600's live LAN object it is exactly the payload that renumbered that router on 2026-09-11", () => {
    expect(buildLanPayload(ex.lan, EX_LIVE_LAN)).toEqual({
      ok: true,
      value: {
        EnableDHCP: true, Name: 'Default', DHCPType: 'DHCPServer', DHCP_MinAddress: '192.168.0.2', DHCP_MaxAddress: '192.168.0.239',
        IPAddress: '192.168.0.1', SubnetMask: '255.255.255.0', DHCP_LeaseTime: 86400, DNS_Type: 'DNSProxy', logout: 0,
      },
    });
  });
  test('a router on 192.168.1.1 gets the plan: address and pool change, its lease time and DNS mode stay', () => {
    const current = { ...EX_LIVE_LAN, IPAddress: '192.168.1.1', DHCP_MinAddress: '192.168.1.2', DHCP_MaxAddress: '192.168.1.254', DHCP_LeaseTime: 43200, DNS_Type: 'DNSRelay' };
    expect(buildLanPayload(nr.lan, current)).toMatchObject({ ok: true, value: { IPAddress: '192.168.0.1', DHCP_MinAddress: '192.168.0.2', DHCP_MaxAddress: '192.168.0.239', DHCP_LeaseTime: 43200, DNS_Type: 'DNSRelay' } });
  });
  test.each([
    ['a LAN object without the whole DHCP block (the pool would silently not stick)', { ...EX_LIVE_LAN, DNS_Type: undefined }, 'lan-field-missing'],
    ['a router relaying DHCP', { ...EX_LIVE_LAN, DHCPType: 'DHCPRelay' }, 'lan-not-a-dhcp-server'],
    ['a router that is not a /24', { ...EX_LIVE_LAN, SubnetMask: '255.255.0.0' }, 'lan-not-a-24'],
  ])('refuses %s', (_, current, kind) => {
    expect(buildLanPayload(nr.lan, current)).toMatchObject({ ok: false, error: { kind } });
  });
});

describe('LAN and reservations', () => {
  test('reads the NR5111 static_dhcp shape (nested, the live reply of 2026-12-18)', () => {
    const nrStatic = { result: 'ZCFG_SUCCESS', Object: [{ StaticDHCPMaxSize: 32, StaticDHCPList: [{ Index: 1, BrWan: 'Default', Enable: true, MACAddr: 'AC:F2:3C:25:E5:9F', IPAddr: '192.168.1.98' }] }] };
    expect(reservationRows(nrStatic)).toEqual([{ index: 1, mac: 'ac:f2:3c:25:e5:9f', ip: '192.168.1.98', enabled: true }]);
  });
  test("reads the EX3600's flat static_dhcp reply, and it holds the plan", () => {
    const rows = reservationRows({ result: 'ZCFG_SUCCESS', Object: EX_LIVE_ROWS });
    expect(rows?.map((r) => r.ip)).toEqual(['192.168.0.28', '192.168.0.80', '192.168.0.29', '192.168.0.58']);
    expect(verdictOf(diffReservations(ex.reservations, rows))).toBe('in-sync');
  });
  test('an unreadable shape is unverified, never "all missing"', () => {
    expect(reservationRows({ Object: [{ Something: 1 }] })).toBeUndefined();
    expect(diffReservations(ex.reservations, undefined)).toEqual({ drifts: [], unverifiable: [{ area: 'reservation', what: 'static DHCP rows' }] });
  });
  test("the NR5111's old .98 reservation for the desktop is removed so its MAC can take .80", () => {
    const p = planReservations(nr.reservations, [{ index: 1, mac: 'ac:f2:3c:25:e5:9f', ip: '192.168.1.98', enabled: true }]);
    expect(p.remove.map((r) => r.index)).toEqual([1]);
    expect(p.add.map((r) => r.ip)).toEqual(['192.168.0.28', '192.168.0.29', '192.168.0.80', '192.168.0.58']);
  });
  test('the LAN block compares the address plan', () => {
    expect(diffLan(ex.lan, { Object: [EX_LIVE_LAN] }).drifts).toEqual([]);
    expect(diffLan(nr.lan, { Object: [{ IPAddress: '192.168.1.1', DHCP_MinAddress: '192.168.1.2', DHCP_MaxAddress: '192.168.1.254' }] }).drifts.length).toBe(3);
  });
});

// ---------------------------------------------------------------- properties of planReservations -------------

/** mulberry32: a small seeded generator, so a failing case reproduces from its seed. */
const rng = (seed: number) => {
  let a = seed >>> 0;
  return (n: number): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) % n);
  };
};
const macOf = (i: number): string => `02:00:00:00:00:${i.toString(16).padStart(2, '0')}`;
const ipOf = (i: number): string => `192.168.0.${i}`;

/**
 * A desired plan (through the production parser, so only valid plans), and a router's rows that obey the router's
 * own rules: one row per MAC, one per IP. Rows are drawn from a small pool of MACs and IPs shared with the plan,
 * so exact rows, half-right rows, disabled rows and unrelated rows all turn up.
 */
/** Up to `tries` (MAC, IP) pairs drawn from `span` MACs and IPs, no MAC and no IP twice: the router's own rule. */
const distinctPairs = (next: (n: number) => number, tries: number, span: number): readonly { mac: string; ip: string }[] => {
  const pairs: { mac: string; ip: string }[] = [];
  for (let k = 0; k < tries; k++) {
    const mac = macOf(next(span));
    const ip = ipOf(next(span) + 2);
    if (!pairs.some((p) => p.mac === mac || p.ip === ip)) pairs.push({ mac, ip });
  }
  return pairs;
};

const scenario = (seed: number): { want: readonly Reservation[]; rows: readonly ReservationRow[] } => {
  const next = rng(seed);
  const raw = {
    ...structuredClone(desiredRaw as Record<string, unknown>),
    addressPlan: {
      lan: { ipAddress: '192.168.0.1', dhcpMin: '192.168.0.2', dhcpMax: '192.168.0.239' },
      reservations: distinctPairs(next, next(6), 12).map((p) => ({ ...p, name: '' })),
    },
  };
  const plan = parseDesired(raw);
  if (!plan.ok) throw new Error(`seed ${seed}: ${JSON.stringify(plan.error)}`);
  const rows = distinctPairs(next, next(8), 14).map((p, k) => ({ index: k + 1, ...p, enabled: next(5) !== 0 }));
  return { want: plan.value.plan.reservations, rows };
};

/** What the router holds after the plan: the removed rows gone, the added ones appended. */
const applyPlan = (want: readonly Reservation[], rows: readonly ReservationRow[]): readonly ReservationRow[] => {
  const { add, remove } = planReservations(want, rows);
  const kept = rows.filter((row) => !remove.includes(row));
  return [...kept, ...add.map((r, k) => ({ index: 100 + k, mac: r.mac, ip: r.ip, enabled: true }))];
};

describe('planReservations, over 2000 generated routers', () => {
  const seeds = Array.from({ length: 2000 }, (_, k) => k + 1);
  test('the generator reaches every kind of row the plan must handle (no property passes vacuously)', () => {
    const kinds = new Set<string>();
    for (const seed of seeds) {
      const { want, rows } = scenario(seed);
      if (want.length === 0) kinds.add('empty plan');
      for (const row of rows) {
        const sameMac = want.find((r) => r.mac === row.mac);
        const sameIp = want.find((r) => r.ip === row.ip);
        if (sameMac !== undefined && sameMac === sameIp) kinds.add(row.enabled ? 'exact' : 'exact but disabled');
        else if (sameMac !== undefined && sameIp !== undefined) kinds.add('MAC of one reservation, IP of another');
        else if (sameMac !== undefined) kinds.add('right MAC, wrong IP');
        else if (sameIp !== undefined) kinds.add('right IP, wrong MAC');
        else kinds.add('unrelated');
      }
    }
    expect([...kinds].sort()).toEqual(['MAC of one reservation, IP of another', 'empty plan', 'exact', 'exact but disabled', 'right IP, wrong MAC', 'right MAC, wrong IP', 'unrelated']);
  });
  test('converges: after the plan the router holds every desired reservation', () => {
    for (const seed of seeds) {
      const { want, rows } = scenario(seed);
      expect({ seed, verdict: verdictOf(diffReservations(want, applyPlan(want, rows))) }).toEqual({ seed, verdict: 'in-sync' });
    }
  });
  test('is idempotent: planning again after the plan has nothing to do', () => {
    for (const seed of seeds) {
      const { want, rows } = scenario(seed);
      const again = planReservations(want, applyPlan(want, rows));
      expect({ seed, add: again.add.length, remove: again.remove.length }).toEqual({ seed, add: 0, remove: 0 });
    }
  });
  test("never asks the router to hold two rows for one MAC or one IP (it refuses the second)", () => {
    for (const seed of seeds) {
      const { want, rows } = scenario(seed);
      const after = applyPlan(want, rows);
      expect({ seed, macs: new Set(after.map((r) => r.mac)).size, ips: new Set(after.map((r) => r.ip)).size }).toEqual({ seed, macs: after.length, ips: after.length });
    }
  });
  test('never removes a correct row, nor a row that shares nothing with the plan', () => {
    for (const seed of seeds) {
      const { want, rows } = scenario(seed);
      for (const row of planReservations(want, rows).remove) {
        const exact = want.some((r) => r.mac === row.mac && r.ip === row.ip) && row.enabled;
        const related = want.some((r) => r.mac === row.mac || r.ip === row.ip);
        expect({ seed, row, exact, related }).toEqual({ seed, row, exact: false, related: true });
      }
    }
  });
});

// ---------------------------------------------------------------- shell against a fake router -------------

type FakeState = { wlan: Json[]; lan: Json; rows: Json[]; shape: 'nested' | 'flat' };

/** A fake router: holds wlan/lan/static_dhcp, takes a band write after `lag` reads, records writes, and counts logins and logouts. */
const fakeRouter = (state: FakeState, lag = 1) => {
  const writes: string[] = [];
  const sessions = { opened: 0, closed: 0 };
  let pending: { payload: Json; reads: number } | undefined;
  let nextIndex = 10;
  const read = async (oid: string): Promise<Json> => {
    if (pending !== undefined && ++pending.reads > lag) {
      const p = pending.payload;
      state.wlan = state.wlan.map((e) =>
        e.Index === p.Index
          ? { ...e, SSID: p.SSID, AutoChannelEnable: false, channel: Number(p.channel), bandwidth: `${String(p.bandwidth)}MHz`, oneSsidEnable: p.oneSsidEnable, PskDisplay: p.psk_value, SecurityMode: p.wpaMode === 'wpa2psk' ? 'WPA2-Personal' : 'WPA3-Personal-Transition' }
          : e,
      );
      pending = undefined;
    }
    if (oid === 'wlan') return { result: 'ZCFG_SUCCESS', Object: state.wlan };
    if (oid === 'lan') return { result: 'ZCFG_SUCCESS', Object: [state.lan] };
    return { result: 'ZCFG_SUCCESS', Object: state.shape === 'flat' ? state.rows : [{ StaticDHCPList: state.rows }] };
  };
  const open = async (): Promise<Dal> => {
    sessions.opened++;
    return {
      get: read,
      write: async (verb, oid, obj) => {
        writes.push(`${verb} ${oid} ${String(obj.Index ?? obj.IPAddr ?? obj.IPAddress)}`);
        if (oid === 'wlan') pending = { payload: obj, reads: 0 };
        if (oid === 'static_dhcp') state.rows = [...state.rows, { Index: nextIndex++, MACAddr: obj.MACAddr, IPAddr: obj.IPAddr, Enable: true }];
        if (oid === 'lan') state.lan = { ...state.lan, IPAddress: obj.IPAddress, DHCP_MinAddress: obj.DHCP_MinAddress, DHCP_MaxAddress: obj.DHCP_MaxAddress };
        return { result: 'ZCFG_SUCCESS' };
      },
      remove: async (oid, index) => {
        writes.push(`DELETE ${oid} ${index}`);
        state.rows = state.rows.filter((r) => r.Index !== index);
        return { result: 'ZCFG_SUCCESS' };
      },
      fetchPath: async () => '',
      close: async () => {
        sessions.closed++;
      },
    };
  };
  return { open, writes, state, sessions };
};

const PLAN_ROWS: Json[] = [
  { Index: 1, MACAddr: '58:47:CA:70:8E:B1', IPAddr: '192.168.0.28', Enable: true },
  { Index: 2, MACAddr: '10:6F:D9:AF:20:73', IPAddr: '192.168.0.29', Enable: true },
  { Index: 3, MACAddr: 'AC:F2:3C:25:E5:9F', IPAddr: '192.168.0.80', Enable: true },
  { Index: 4, MACAddr: '90:70:69:6E:53:AC', IPAddr: '192.168.0.58', Enable: true },
];

describe('apply against a fake router', () => {
  const instant = { pollMs: 1, deadlineMs: 50, wait: async () => {} };
  const secrets = { user: 'admin', password: 'x', psk: PSK };

  test('drives the NR5111 from its post-restart state to the desired one, 2.4 GHz before 5 GHz, on one login', async () => {
    const fake = fakeRouter({
      wlan: [twoG({ AutoChannelEnable: true, channel: 11, bandwidth: '40MHz' }), entry({ AutoChannelEnable: true, channel: 52 })],
      lan: EX_LIVE_LAN,
      rows: PLAN_ROWS,
      shape: 'nested',
    });
    const log: string[] = [];
    expect(await applyRouter(nr, fake.open, secrets, (l) => log.push(l), instant)).toBe(true);
    expect(fake.writes).toEqual(['PUT wlan 1', 'PUT wlan 5']);
    expect(fake.sessions).toEqual({ opened: 1, closed: 1 });
    expect((await compareRouter(nr, await fake.open(), PSK)).drifts).toEqual([]);
    expect(log.join('\n')).not.toContain('bredband-psk');
  });

  test('a router already in sync gets no writes, and its one session is logged out', async () => {
    const fake = fakeRouter({ wlan: [twoG(), entry({})], lan: EX_LIVE_LAN, rows: PLAN_ROWS, shape: 'nested' });
    expect(await applyRouter(nr, fake.open, secrets, () => {}, instant)).toBe(true);
    expect(fake.writes).toEqual([]);
    expect(fake.sessions).toEqual({ opened: 1, closed: 1 });
  });

  test('a read that fails (the radio restarting) costs one new login, not one per poll', async () => {
    const fake = fakeRouter({ wlan: [twoG(), entry({ channel: 52 })], lan: EX_LIVE_LAN, rows: PLAN_ROWS, shape: 'nested' }, 3);
    const log: string[] = [];
    let failNext = false;
    const flaky = async (): Promise<Dal> => {
      const dal = await fake.open();
      return { ...dal, write: async (v, o, b) => { failNext = true; return dal.write(v, o, b); }, get: async (oid) => { if (failNext) { failNext = false; throw new Error('ECONNRESET'); } return dal.get(oid); } };
    };
    expect(await applyRouter(nr, flaky, secrets, (l) => log.push(l), instant)).toBe(true);
    expect(fake.sessions.opened).toBe(2);
    expect(fake.sessions.closed).toBe(1); // the dead one is dropped, the live one logged out
  });

  test('a write the router never takes is reported as not applied', async () => {
    const fake = fakeRouter({ wlan: [twoG(), entry({ channel: 52 })], lan: EX_LIVE_LAN, rows: PLAN_ROWS, shape: 'nested' }, 1_000_000);
    const log: string[] = [];
    expect(await applyRouter(nr, fake.open, secrets, (l) => log.push(l), instant)).toBe(false);
    expect(log.some((l) => l.includes('NOT APPLIED'))).toBe(true);
    expect(fake.sessions.closed).toBe(fake.sessions.opened);
  });

  test('the EX3600 (flat rows, as it replies): a wrong row is removed first, the missing one added', async () => {
    const rows = [...EX_LIVE_ROWS.slice(0, 3), { Index: 4, BrWan: 'Default', Enable: true, MACAddr: '00:00:00:00:00:02', IPAddr: '192.168.0.58' }];
    const fake = fakeRouter({ wlan: [EX_LIVE_2G, EX_LIVE_5G], lan: EX_LIVE_LAN, rows, shape: 'flat' });
    expect(await applyRouter(ex, fake.open, { ...secrets, psk: EX_PSK }, () => {}, instant)).toBe(true);
    expect(fake.writes).toEqual(['DELETE static_dhcp 4', 'POST static_dhcp 192.168.0.58']);
    expect(verdictOf(await compareRouter(ex, await fake.open(), EX_PSK))).toBe('in-sync');
  });
});

describe('keepSession', () => {
  test('a failed logout is reported, not thrown: the router ends the session when it idles out', async () => {
    const log: string[] = [];
    const s = keepSession(async () => ({ get: async () => ({}), write: async () => ({}), remove: async () => ({}), fetchPath: async () => '', close: async () => { throw new Error('EHOSTUNREACH'); } }), (l) => log.push(l));
    await s.use((dal) => dal.get('lan'));
    await s.end();
    expect(log.some((l) => l.startsWith('logout failed'))).toBe(true);
  });
});

describe('renumber against a fake router', () => {
  const instant = { pollMs: 1, deadlineMs: 50, wait: async () => {} };
  const OLD = 'https://192.168.1.1';
  const nrAtFactoryLan = (): FakeState => ({
    wlan: [twoG(), entry({})],
    lan: { ...EX_LIVE_LAN, IPAddress: '192.168.1.1', DHCP_MinAddress: '192.168.1.2', DHCP_MaxAddress: '192.168.1.254' },
    rows: [{ Index: 1, MACAddr: 'AC:F2:3C:25:E5:9F', IPAddr: '192.168.1.98', Enable: true }],
    shape: 'nested',
  });
  /** The fake answers at whichever origin its LAN address is, naming the model given. */
  const ports = (fake: ReturnType<typeof fakeRouter>, model: string | undefined) => ({
    probe: async (origin: string): Promise<Probe> =>
      origin === `https://${String(fake.state.lan.IPAddress)}` ? { kind: 'present', model } : { kind: 'absent', why: 'EHOSTUNREACH' },
    open: async (origin: string): Promise<Dal> => {
      if (origin !== `https://${String(fake.state.lan.IPAddress)}`) throw new Error('EHOSTUNREACH');
      return fake.open();
    },
  });

  test('moves the NR5111 onto the plan in one LAN write, then finds it at the plan address', async () => {
    const fake = fakeRouter(nrAtFactoryLan());
    const log: string[] = [];
    expect(await renumberRouter(desired, nr, OLD, ports(fake, 'NR5111'), (l) => log.push(l), false, instant)).toBe(true);
    expect(fake.writes).toEqual(['PUT lan 192.168.0.1']);
    expect(fake.state.lan).toMatchObject({ IPAddress: '192.168.0.1', DHCP_MinAddress: '192.168.0.2', DHCP_MaxAddress: '192.168.0.239' });
    expect(log.at(-1)).toStartWith('RENUMBERED 3bredband');
  });
  test('--dry-run shows the write and sends nothing', async () => {
    const fake = fakeRouter(nrAtFactoryLan());
    const log: string[] = [];
    expect(await renumberRouter(desired, nr, OLD, ports(fake, 'NR5111'), (l) => log.push(l), true, instant)).toBe(true);
    expect(fake.writes).toEqual([]);
    expect(log.some((l) => l.startsWith('would PUT lan'))).toBe(true);
    expect(fake.sessions).toEqual({ opened: 1, closed: 1 });
  });
  test('a router already on the plan is left alone', async () => {
    const fake = fakeRouter({ ...nrAtFactoryLan(), lan: EX_LIVE_LAN });
    expect(await renumberRouter(desired, nr, desired.origin, ports(fake, 'NR5111'), () => {}, false, instant)).toBe(true);
    expect(fake.writes).toEqual([]);
  });
  test('refuses when the router at <origin> is not the one named, and when it names no model', async () => {
    const fake = fakeRouter(nrAtFactoryLan());
    expect(await renumberRouter(desired, nr, OLD, ports(fake, 'EX3600-T0'), () => {}, false, instant)).toBe(false);
    expect(await renumberRouter(desired, nr, OLD, ports(fake, undefined), () => {}, false, instant)).toBe(false);
    expect(fake.writes).toEqual([]);
    expect(fake.sessions.opened).toBe(0);
  });
  test('refuses a LAN object without the whole DHCP block', async () => {
    const fake = fakeRouter({ ...nrAtFactoryLan(), lan: { IPAddress: '192.168.1.1', DHCP_MinAddress: '192.168.1.2', DHCP_MaxAddress: '192.168.1.254' } });
    expect(await renumberRouter(desired, nr, OLD, ports(fake, 'NR5111'), () => {}, false, instant)).toBe(false);
    expect(fake.writes).toEqual([]);
  });
  test('reports NOT RENUMBERED when the router never shows up at the plan address', async () => {
    const fake = fakeRouter(nrAtFactoryLan());
    const stuck = { ...ports(fake, 'NR5111'), probe: async (o: string): Promise<Probe> => (o === OLD ? { kind: 'present', model: 'NR5111' } : { kind: 'absent', why: 'EHOSTUNREACH' }) };
    const log: string[] = [];
    expect(await renumberRouter(desired, nr, OLD, stuck, (l) => log.push(l), false, instant)).toBe(false);
    expect(log.at(-1)).toStartWith('NOT RENUMBERED');
  });
});

// ---------------------------------------------------------------- what the homelab can open ----------------

/** Top-level keys of a sops YAML file: the key names are plaintext, only the values are encrypted. */
const sopsKeys = (file: string): ReadonlySet<string> =>
  new Set(readFileSync(new URL(`../secrets/hosts/homelab/${file}`, import.meta.url), 'utf8').match(/^[A-Za-z0-9_-]+(?=:)/gm) ?? []);

/**
 * Sealed for the desktop only (secrets/hosts/desktop/), waiting to be copied into secrets/hosts/homelab/ with the
 * peterstorm key (secrets/README.md). Until then the homelab leaves them out (lib/sops.nix `sealedKeys`) and warns
 * on every rebuild, so the 3Bredband NR5111 cannot be checked from there. A ratchet: sealing them fails this test
 * until the list is emptied, and a new secret nobody sealed fails it too.
 */
const NOT_YET_SEALED = ['router.yaml#nr5111_user', 'router.yaml#nr5111_admin_password', 'wifi.yaml#bredband-psk'];

describe('secrets', () => {
  test('the secrets routers.json names that the homelab has not sealed are exactly the known, pending ones', () => {
    const missing = desired.secrets.filter((s) => !sopsKeys(s.file).has(s.key)).map((s) => `${s.file}#${s.key}`);
    expect(missing).toEqual(NOT_YET_SEALED);
  });
});
