// Travelmate-backed saved uplinks ("Repeater" on the Internet screen).
//
// Unlike Extend Wi-Fi (repeater.ts: one ad-hoc sta iface), Travelmate keeps a
// PRIORITY LIST of known networks and roams between them — the GL.iNet travel
// workflow. Model and join logic live in ./travel/uplinks (pure, tested);
// this file is the I/O glue. Degrades to installed:false when the travelmate
// package is absent (same pattern as qos/usb).

import { call } from './ubus';
import { applyWithRollback, type UciStageOp } from './travel/ucitxn';
import {
  DEFAULT_TRM_IFACE,
  computeWirelessOrder,
  isDuplicateUplink,
  mapSavedUplinks,
  nextUplinkName,
  type UplinkInput,
} from './travel/uplinks';
import type { SavedUplink, UciSectionMap } from './travel/types';

export interface TrmRuntime {
  status: string;
  connected: boolean;
  /** Travelmate's active netcheck: true = real internet, false = connected
   *  but walled (captive portal), undefined = not reported. */
  netOk?: boolean;
  /** The captive portal travelmate detected ("net cp '<host>'"), as a URL. */
  portalUrl?: string;
  stationSsid?: string;
  stationBssid?: string;
  stationRadio?: string;
  stationMac?: string;
  stationIface?: string;
  lastRun?: string;
}

export interface TravelmateState {
  installed: boolean;
  enabled: boolean;
  trmIface: string;
  uplinks: SavedUplink[];
  runtime?: TrmRuntime;
  /** Raw section maps, needed to stage edits. */
  raw: {
    radios: UciSectionMap;
    wifiIfaces: UciSectionMap;
    tmUplinks: UciSectionMap;
    globalSid?: string;
  };
}

type UciValues = { values?: Record<string, Record<string, unknown>> };

async function getSections(config: string, type?: string): Promise<UciSectionMap> {
  const r = await call<UciValues>('uci', 'get', type ? { config, type } : { config }).catch(
    () => ({ values: {} }),
  );
  return (r?.values ?? {}) as UciSectionMap;
}

function parseRuntime(text: string): TrmRuntime | undefined {
  try {
    const d = (JSON.parse(text) as { data?: Record<string, string> }).data ?? {};
    const status = d['travelmate_status'] ?? '';
    const [radio, ssid, bssid] = (d['station_id'] ?? '').split('/');
    const cp = status.match(/net cp '([^']+)'/);
    return {
      status,
      connected: /connected/.test(status),
      netOk: /net ok/.test(status) ? true : /net (nok|cp)/.test(status) ? false : undefined,
      portalUrl: cp ? (cp[1].startsWith('http') ? cp[1] : `http://${cp[1]}`) : undefined,
      stationRadio: radio || undefined,
      stationSsid: ssid && ssid !== '-' ? ssid : undefined,
      stationBssid: bssid && bssid !== '-' ? bssid : undefined,
      stationMac: d['station_mac'] || undefined,
      stationIface: d['station_interface'] || undefined,
      lastRun: d['last_run'] || undefined,
    };
  } catch {
    return undefined;
  }
}

export async function loadTravelmate(): Promise<TravelmateState> {
  let tm: UciSectionMap;
  try {
    const r = await call<UciValues>('uci', 'get', { config: 'travelmate' });
    tm = (r?.values ?? {}) as UciSectionMap;
  } catch {
    return {
      installed: false,
      enabled: false,
      trmIface: DEFAULT_TRM_IFACE,
      uplinks: [],
      raw: { radios: {}, wifiIfaces: {}, tmUplinks: {} },
    };
  }

  const global = Object.values(tm).find((s) => s['.type'] === 'travelmate');
  const tmUplinks: UciSectionMap = {};
  for (const [n, s] of Object.entries(tm)) if (s['.type'] === 'uplink') tmUplinks[n] = s;
  const trmIface =
    typeof global?.['trm_iface'] === 'string' && global['trm_iface']
      ? (global['trm_iface'] as string)
      : DEFAULT_TRM_IFACE;

  const radios = await getSections('wireless', 'wifi-device');
  const wifiIfaces = await getSections('wireless', 'wifi-iface');

  const rt = await call<{ data?: string }>('file', 'read', {
    path: '/var/run/travelmate/trm_runtime.json',
  }).catch(() => null);

  return {
    installed: true,
    enabled: global?.['trm_enabled'] === '1',
    trmIface,
    uplinks: mapSavedUplinks({ trmIface, radios, wifiIfaces, tmUplinks }),
    runtime: rt?.data ? parseRuntime(rt.data) : undefined,
    raw: { radios, wifiIfaces, tmUplinks, globalSid: global?.['.name'] },
  };
}

/**
 * Cheap poll for the topbar: travelmate's own netcheck verdict plus the
 * detected portal URL (if any), one file read. `ok: null` when travelmate
 * isn't installed/running (callers fall back to interface state alone).
 */
export async function repeaterNetCheck(): Promise<{ ok: boolean | null; portalUrl?: string }> {
  const rt = await call<{ data?: string }>('file', 'read', {
    path: '/var/run/travelmate/trm_runtime.json',
  }).catch(() => null);
  if (!rt?.data) return { ok: null };
  const parsed = parseRuntime(rt.data);
  return { ok: parsed?.netOk ?? null, portalUrl: parsed?.portalUrl };
}

/** Kick travelmate so it re-evaluates the uplink list. Best effort. */
async function restartTravelmate(): Promise<void> {
  await call('file', 'exec', {
    command: '/etc/init.d/travelmate',
    params: ['restart'],
  }).catch(() => {});
}

/** Verify step for applyWithRollback: the router must still answer. */
const verifyReachable = async () => {
  await call('uci', 'get', { config: 'travelmate', section: '@travelmate[0]' }).catch(
    async () => {
      await call('system', 'board', {});
    },
  );
};

/** Find the travelmate.@uplink section paired with a saved uplink. */
function tmSectionFor(st: TravelmateState, u: SavedUplink): string | undefined {
  const norm = (b?: unknown) => (typeof b === 'string' ? b.toUpperCase() : '');
  return Object.values(st.raw.tmUplinks).find(
    (t) =>
      t['device'] === u.device &&
      t['ssid'] === u.ssid &&
      (!u.bssid || norm(t['bssid']) === u.bssid),
  )?.['.name'];
}

export async function addUplink(st: TravelmateState, input: UplinkInput): Promise<void> {
  if (isDuplicateUplink(st.raw.wifiIfaces, input)) {
    throw new Error('This network is already saved for that radio.');
  }
  const name = nextUplinkName(st.raw.wifiIfaces);
  const wifiValues: Record<string, string | string[]> = {
    device: input.device,
    mode: 'sta',
    network: st.trmIface,
    ssid: input.ssid,
    encryption: input.encryption,
    // Travelmate enables the winning uplink itself; new entries start off.
    disabled: '1',
  };
  if (input.bssid) wifiValues.bssid = input.bssid;
  if (input.key) wifiValues.key = input.key;
  if (input.macaddr) wifiValues.macaddr = input.macaddr.toLowerCase();
  const tmValues: Record<string, string | string[]> = {
    device: input.device,
    ssid: input.ssid,
    enabled: '1',
  };
  if (input.bssid) tmValues.bssid = input.bssid;

  const ops: UciStageOp[] = [
    { op: 'add', config: 'wireless', type: 'wifi-iface', name, values: wifiValues },
    { op: 'add', config: 'travelmate', type: 'uplink', values: tmValues },
  ];
  await applyWithRollback(call, ops, { verify: verifyReachable });
  await restartTravelmate();
}

export async function setUplinkEnabled(
  st: TravelmateState,
  u: SavedUplink,
  on: boolean,
): Promise<void> {
  const sid = tmSectionFor(st, u);
  if (!sid) throw new Error('Saved network not found in travelmate config');
  await applyWithRollback(
    call,
    [{ op: 'set', config: 'travelmate', section: sid, values: { enabled: on ? '1' : '0' } }],
    { verify: verifyReachable },
  );
  await restartTravelmate();
}

/** Edit a saved network in place; `input.key` empty keeps the stored one. */
export async function modifyUplink(
  st: TravelmateState,
  u: SavedUplink,
  input: UplinkInput,
): Promise<void> {
  const wifi = st.raw.wifiIfaces[u.id];
  if (!wifi) throw new Error('Saved network not found');

  const values: Record<string, string | string[]> = {
    device: input.device,
    ssid: input.ssid,
    encryption: input.encryption,
  };
  if (input.key) values.key = input.key;
  if (input.bssid) values.bssid = input.bssid;
  if (input.macaddr) values.macaddr = input.macaddr.toLowerCase();
  const ops: UciStageOp[] = [{ op: 'set', config: 'wireless', section: u.id, values }];

  const open = input.encryption === 'none' || input.encryption === 'owe';
  const stale: string[] = [];
  if (!input.bssid && wifi['bssid']) stale.push('bssid');
  if (open && wifi['key']) stale.push('key');
  if (!input.macaddr && wifi['macaddr']) stale.push('macaddr'); // back to factory
  if (stale.length) ops.push({ op: 'delete', config: 'wireless', section: u.id, options: stale });

  // Keep the paired travelmate section's join signature in sync.
  const tmSid = tmSectionFor(st, u);
  if (tmSid) {
    const tmValues: Record<string, string | string[]> = {
      device: input.device,
      ssid: input.ssid,
    };
    if (input.bssid) tmValues.bssid = input.bssid;
    ops.push({ op: 'set', config: 'travelmate', section: tmSid, values: tmValues });
    if (!input.bssid && st.raw.tmUplinks[tmSid]?.['bssid']) {
      ops.push({ op: 'delete', config: 'travelmate', section: tmSid, option: 'bssid' });
    }
  }

  await applyWithRollback(call, ops, { verify: verifyReachable });
  await restartTravelmate();
}

export async function forgetUplink(st: TravelmateState, u: SavedUplink): Promise<void> {
  const ops: UciStageOp[] = [];
  if (st.raw.wifiIfaces[u.id]) ops.push({ op: 'delete', config: 'wireless', section: u.id });
  const sid = tmSectionFor(st, u);
  if (sid) ops.push({ op: 'delete', config: 'travelmate', section: sid });
  if (!ops.length) return;
  await applyWithRollback(call, ops, { verify: verifyReachable });
  await restartTravelmate();
}

/** `ids` = wifi-iface section names of ALL saved uplinks, in the new order. */
export async function reorderUplinks(st: TravelmateState, ids: string[]): Promise<void> {
  const order = computeWirelessOrder(st.raw.radios, st.raw.wifiIfaces, st.trmIface, ids);
  await applyWithRollback(call, [{ op: 'order', config: 'wireless', sections: order }], {
    verify: verifyReachable,
  });
  await restartTravelmate();
}

/** Master switch: travelmate.global.trm_enabled. */
export async function setRepeaterEnabled(st: TravelmateState, on: boolean): Promise<void> {
  const sid = st.raw.globalSid;
  if (!sid) throw new Error('travelmate global section missing');
  await applyWithRollback(
    call,
    [{ op: 'set', config: 'travelmate', section: sid, values: { trm_enabled: on ? '1' : '0' } }],
    { verify: verifyReachable },
  );
  await restartTravelmate();
}
