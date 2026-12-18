// Offline tests of scripts/network/router-state: the desired state in routers.json parses, the comparison and
// the write payloads match each router's own page, and apply drives a fake router to the desired state.
// Run: bun test tests/router-state.test.ts   (also a flake check: nix build .#checks.<system>.router-state)
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  type Json,
  type Router,
  buildBandPayload,
  diffBand,
  diffLan,
  diffReservations,
  maskSecrets,
  parseDesired,
  planReservations,
  reservationRows,
} from '../scripts/network/router-state/core.ts';
import type { Dal } from '../scripts/network/router-state/dal.ts';
import { applyRouter, compareRouter } from '../scripts/network/router-state/main.ts';

const desiredRaw: unknown = JSON.parse(readFileSync(new URL('../scripts/network/routers.json', import.meta.url), 'utf8'));
const parsed = parseDesired(desiredRaw);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
const routers = parsed.value;
const byId = (id: string): Router => {
  const r = routers.find((x) => x.id === id);
  if (r === undefined) throw new Error(id);
  return r;
};
const nr = byId('3bredband');
const ex = byId('freebritney');
const PSK = { '2g': 'britney-psk', '5g': 'bredband-psk' } as const;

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

describe('routers.json', () => {
  test('describes both routers', () => {
    expect(routers.map((r) => r.id).sort()).toEqual(['3bredband', 'freebritney']);
  });
  test('the old router keeps the documented address plan', () => {
    expect(ex.lan).toEqual({ ipAddress: '192.168.0.1', dhcpMin: '192.168.0.2', dhcpMax: '192.168.0.239' });
    expect(ex.reservations.map((r) => r.ip)).toEqual(['192.168.0.28', '192.168.0.29', '192.168.0.80', '192.168.0.58']);
  });
  test('both routers broadcast FreeBritney on 2.4 GHz, so the plug joins either', () => {
    expect(nr.wifi['2g'].ssid).toBe('FreeBritney');
    expect(ex.wifi['2g'].ssid).toBe('FreeBritney');
    expect(nr.wifi['2g'].pskEnv).toBe(ex.wifi['2g'].pskEnv);
  });
  test('rejects Auto, a 40 MHz 2.4 GHz width, WPA3 on the EX3600 and duplicate reservations', () => {
    // A mutable copy of our own fixture, typed only as deep as the mutations below reach.
    type Editable = { routers: Record<string, { wifi: Record<string, Record<string, unknown>>; reservations: unknown[]; lan: Record<string, unknown> }> };
    const mutate = (f: (r: Editable) => void): boolean => {
      const copy: Editable = structuredClone(desiredRaw) as Editable;
      f(copy);
      return parseDesired(copy).ok;
    };
    const nrW = (r: Editable, band: string) => r.routers['3bredband']!.wifi[band]!;
    const exR = (r: Editable) => r.routers.freebritney!;
    expect(mutate(() => {})).toBe(true);
    expect(mutate((r) => { nrW(r, '5g').channel = 0; })).toBe(false);
    expect(mutate((r) => { nrW(r, '2g').bandwidth = 40; })).toBe(false);
    expect(mutate((r) => { exR(r).wifi['5g']!.security = 'WPA3-Personal-Transition'; })).toBe(false);
    expect(mutate((r) => { exR(r).reservations.push({ mac: '00:11:22:33:44:55', ip: '192.168.0.28', name: 'dup' }); })).toBe(false);
    expect(mutate((r) => { exR(r).lan.ipAddress = '192.168.0.256'; })).toBe(false);
  });
});

describe('diffBand', () => {
  test('a router as desired is in sync', () => {
    expect(diffBand('5g', nr.wifi['5g'], PSK['5g'], entry({})).drifts).toEqual([]);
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
  test('EX3600 5 GHz: WPA2 with the page fields the old router needs', () => {
    const r = buildBandPayload(ex, '5g', 'britney-psk', entry({ SSID: 'FreeBritney5GHz', SecurityMode: 'WPA2-Personal', AutoChannelEnable: true, channel: 104, wlpmf: 'capable' }));
    expect(r.ok && r.value).toMatchObject({ wpaMode: 'wpa2psk', channel: '36', bandwidth: '80', wlpmf: 'capable', channel_changed: 1 });
  });
  test('EX3600: channel_changed is 0 only when already fixed on that channel', () => {
    const r = buildBandPayload(ex, '5g', 'p', entry({ AutoChannelEnable: false, channel: 36 }));
    expect(r.ok && r.value.channel_changed).toBe(0);
    const auto = buildBandPayload(ex, '5g', 'p', entry({ AutoChannelEnable: true, channel: 36 }));
    expect(auto.ok && auto.value.channel_changed).toBe(1);
  });
  test('2.4 GHz is Index 1 at 20 MHz from the 2.4 GHz channel list', () => {
    const r = buildBandPayload(nr, '2g', PSK['2g'], twoG({ AutoChannelEnable: true, channel: 11, bandwidth: '40MHz' }));
    expect(r.ok && r.value).toMatchObject({ Index: 1, channel: '1', bandwidth: '20', wpaMode: 'wpa2psk', SSID: 'FreeBritney' });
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

describe('LAN and reservations', () => {
  const nrStatic = { result: 'ZCFG_SUCCESS', Object: [{ StaticDHCPMaxSize: 32, StaticDHCPList: [{ Index: 1, BrWan: 'Default', Enable: true, MACAddr: 'AC:F2:3C:25:E5:9F', IPAddr: '192.168.1.98' }] }] };
  test('reads the NR5111 static_dhcp shape (the live reply of 2026-12-18) and is in sync', () => {
    const rows = reservationRows(nrStatic);
    expect(rows).toEqual([{ index: 1, mac: 'ac:f2:3c:25:e5:9f', ip: '192.168.1.98', enabled: true }]);
    expect(diffReservations(nr.reservations, rows).drifts).toEqual([]);
  });
  test('reads a reply whose objects are the rows', () => {
    expect(reservationRows({ Object: [{ Index: 3, MACAddr: 'aa:bb:cc:dd:ee:ff', IPAddr: '192.168.0.9', Enable: true }] })).toEqual([{ index: 3, mac: 'aa:bb:cc:dd:ee:ff', ip: '192.168.0.9', enabled: true }]);
  });
  test('an unreadable shape is unverified, never "all missing"', () => {
    expect(reservationRows({ Object: [{ Something: 1 }] })).toBeUndefined();
    expect(diffReservations(ex.reservations, undefined)).toEqual({ drifts: [], unverifiable: [{ area: 'reservation', what: 'static DHCP rows' }] });
  });
  test('a reserved IP held by another MAC is deleted and re-added; correct rows are untouched', () => {
    const rows = [
      { index: 1, mac: '58:47:ca:70:8e:b1', ip: '192.168.0.28', enabled: true },
      { index: 2, mac: '00:00:00:00:00:01', ip: '192.168.0.80', enabled: true },
    ];
    const p = planReservations(ex.reservations, rows);
    expect(p.remove.map((r) => r.index)).toEqual([2]);
    expect(p.add.map((r) => r.ip)).toEqual(['192.168.0.29', '192.168.0.80', '192.168.0.58']);
  });
  test('the LAN block compares the address plan', () => {
    const lan = { Object: [{ IPAddress: '192.168.1.1', DHCP_MinAddress: '192.168.1.2', DHCP_MaxAddress: '192.168.1.254' }] };
    expect(diffLan(nr.lan, lan).drifts).toEqual([]);
    expect(diffLan(ex.lan, lan).drifts.length).toBe(3);
  });
});

/** A fake router: holds wlan/lan/static_dhcp, applies a band write after `lag` reads, records writes. */
const fakeRouter = (state: { wlan: Json[]; lan: Json; rows: Json[] }, lag = 1) => {
  const writes: string[] = [];
  let pending: { payload: Json; reads: number } | undefined;
  let nextIndex = 10;
  const dal: Dal = {
    get: async (oid) => {
      if (pending !== undefined && ++pending.reads > lag) {
        const p = pending.payload;
        state.wlan = state.wlan.map((e) =>
          e.Index === p.Index
            ? { ...e, SSID: p.SSID, AutoChannelEnable: false, channel: Number(p.channel), bandwidth: `${String(p.bandwidth)}MHz`, oneSsidEnable: p.oneSsidEnable, PskDisplay: p.psk_value, SecurityMode: p.wpaMode === 'wpa2psk' ? 'WPA2-Personal' : 'WPA3-Personal-Transition' }
            : e,
        );
        pending = undefined;
      }
      if (oid === 'wlan') return { Object: state.wlan };
      if (oid === 'lan') return { Object: [state.lan] };
      return { Object: [{ StaticDHCPList: state.rows }] };
    },
    write: async (verb, oid, obj) => {
      writes.push(`${verb} ${oid} ${String(obj.Index ?? obj.IPAddr)}`);
      if (oid === 'wlan') pending = { payload: obj, reads: 0 };
      if (oid === 'static_dhcp') state.rows = [...state.rows, { Index: nextIndex++, MACAddr: obj.MACAddr, IPAddr: obj.IPAddr, Enable: true }];
      return { result: 'ZCFG_SUCCESS' };
    },
    remove: async (oid, index) => {
      writes.push(`DELETE ${oid} ${index}`);
      state.rows = state.rows.filter((r) => r.Index !== index);
      return { result: 'ZCFG_SUCCESS' };
    },
    fetchPath: async () => '',
  };
  return { dal, writes, state };
};

describe('apply against a fake router', () => {
  const instant = { pollMs: 1, deadlineMs: 50, wait: async () => {} };
  const secrets = { user: 'admin', password: 'x', psk: PSK };
  const nrLan = { IPAddress: '192.168.1.1', DHCP_MinAddress: '192.168.1.2', DHCP_MaxAddress: '192.168.1.254' };

  test('drives the NR5111 from its post-restart state to the desired one, 2.4 GHz before 5 GHz', async () => {
    const fake = fakeRouter({
      wlan: [twoG({ AutoChannelEnable: true, channel: 11, bandwidth: '40MHz' }), entry({ AutoChannelEnable: true, channel: 52 })],
      lan: nrLan,
      rows: [{ Index: 1, MACAddr: 'ac:f2:3c:25:e5:9f', IPAddr: '192.168.1.98', Enable: true }],
    });
    const log: string[] = [];
    expect(await applyRouter(nr, async () => fake.dal, secrets, (l) => log.push(l), instant)).toBe(true);
    expect(fake.writes).toEqual(['PUT wlan 1', 'PUT wlan 5']);
    expect((await compareRouter(nr, fake.dal, PSK)).drifts).toEqual([]);
    expect(log.join('\n')).not.toContain('bredband-psk');
  });

  test('a router already in sync gets no writes', async () => {
    const fake = fakeRouter({ wlan: [twoG(), entry({})], lan: nrLan, rows: [{ Index: 1, MACAddr: 'ac:f2:3c:25:e5:9f', IPAddr: '192.168.1.98', Enable: true }] });
    expect(await applyRouter(nr, async () => fake.dal, secrets, () => {}, instant)).toBe(true);
    expect(fake.writes).toEqual([]);
  });

  test('a write the router never takes is reported as not applied', async () => {
    const fake = fakeRouter({ wlan: [twoG(), entry({ channel: 52 })], lan: nrLan, rows: [{ Index: 1, MACAddr: 'ac:f2:3c:25:e5:9f', IPAddr: '192.168.1.98', Enable: true }] }, 1_000_000);
    const log: string[] = [];
    expect(await applyRouter(nr, async () => fake.dal, secrets, (l) => log.push(l), instant)).toBe(false);
    expect(log.some((l) => l.includes('NOT APPLIED'))).toBe(true);
  });

  test('the old router: missing reservations are added, a wrong row removed first', async () => {
    const exState = {
      wlan: [twoG({ PskDisplay: 'britney-psk' }), entry({ SSID: 'FreeBritney5GHz', SecurityMode: 'WPA2-Personal', PskDisplay: 'britney-psk', channel: 36, bandwidth: '80MHz' })],
      lan: { IPAddress: '192.168.0.1', DHCP_MinAddress: '192.168.0.2', DHCP_MaxAddress: '192.168.0.239' },
      rows: [
        { Index: 1, MACAddr: '58:47:CA:70:8E:B1', IPAddr: '192.168.0.28', Enable: true },
        { Index: 2, MACAddr: '10:6F:D9:AF:20:73', IPAddr: '192.168.0.29', Enable: true },
        { Index: 3, MACAddr: 'AC:F2:3C:25:E5:9F', IPAddr: '192.168.0.80', Enable: true },
        { Index: 4, MACAddr: '00:00:00:00:00:02', IPAddr: '192.168.0.58', Enable: true },
      ],
    };
    const fake = fakeRouter(exState);
    const psk = { '2g': 'britney-psk', '5g': 'britney-psk' };
    expect(await applyRouter(ex, async () => fake.dal, { ...secrets, psk }, () => {}, instant)).toBe(true);
    expect(fake.writes).toEqual(['DELETE static_dhcp 4', 'POST static_dhcp 192.168.0.58']);
    expect((await compareRouter(ex, fake.dal, psk)).drifts).toEqual([]);
  });
});
