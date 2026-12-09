// Dev-only stateful mock of rpcd's `uci` object (used via mockUbus.ts).
//
// Models just enough semantics for the screens to be driven end-to-end in
// mock mode: get (whole config / by section / by type), set, add, delete,
// order, changes, revert, and apply/confirm/rollback. Writes mutate the
// in-memory DB immediately (like uci's staged view); `changes` reports the
// ops staged since the last apply; `revert`/`rollback` restore the snapshot
// taken when a config was first touched.
//
// Fixture state: a GL-AXT1800-style travel router — two radios, one AP per
// band, Travelmate installed with two saved uplinks (the hotel one
// connected), stock firewall, no WireGuard profiles yet.

type Section = Record<string, unknown>;
type Config = Record<string, Section>;

function sect(type: string, anon: boolean, v: Record<string, unknown>): Section {
  return { '.type': type, '.anonymous': anon, ...v };
}

function seed(): Record<string, Config> {
  return {
    network: {
      loopback: sect('interface', false, { proto: 'static', device: 'lo' }),
      lan: sect('interface', false, {
        proto: 'static', device: 'br-lan', ipaddr: '192.168.8.1', netmask: '255.255.255.0',
      }),
      wan: sect('interface', false, { proto: 'dhcp', device: 'eth0' }),
      trm_wwan: sect('interface', false, { proto: 'dhcp' }),
    },
    wireless: {
      radio0: sect('wifi-device', false, { type: 'mac80211', band: '5g', channel: '36', htmode: 'HE80' }),
      radio1: sect('wifi-device', false, { type: 'mac80211', band: '2g', channel: '6', htmode: 'HE20' }),
      default_radio0: sect('wifi-iface', false, {
        device: 'radio0', mode: 'ap', network: 'lan', ssid: 'UnTangled-5G', encryption: 'sae-mixed',
      }),
      default_radio1: sect('wifi-iface', false, {
        device: 'radio1', mode: 'ap', network: 'lan', ssid: 'UnTangled', encryption: 'sae-mixed',
      }),
      trm_uplink1: sect('wifi-iface', false, {
        device: 'radio0', mode: 'sta', network: 'trm_wwan', ssid: 'MarriottBonvoy',
        bssid: '9C:8C:D8:4D:1D:B0', encryption: 'none', disabled: '0',
      }),
      trm_uplink2: sect('wifi-iface', false, {
        device: 'radio0', mode: 'sta', network: 'trm_wwan', ssid: 'HomeNet',
        encryption: 'sae', key: 'mock-password', disabled: '1',
      }),
    },
    travelmate: {
      global: sect('travelmate', false, {
        trm_enabled: '1', trm_iface: 'trm_wwan', trm_captive: '1', trm_netcheck: '1',
      }),
      cfg_tm1: sect('uplink', true, {
        device: 'radio0', ssid: 'MarriottBonvoy', bssid: '9C:8C:D8:4D:1D:B0',
        enabled: '1', con_start: '2026.12.08-20:11:04',
      }),
      cfg_tm2: sect('uplink', true, {
        device: 'radio0', ssid: 'HomeNet', enabled: '1', con_end: '2026.12.05-08:02:57',
      }),
    },
    firewall: {
      cfg_defaults: sect('defaults', true, { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }),
      cfg_zone_lan: sect('zone', true, { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }),
      cfg_zone_wan: sect('zone', true, {
        name: 'wan', network: ['wan', 'trm_wwan'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', mtu_fix: '1',
      }),
      cfg_fwd_lw: sect('forwarding', true, { src: 'lan', dest: 'wan' }),
    },
    dhcp: {
      cfg_dnsmasq: sect('dnsmasq', true, { domainneeded: '1', localise_queries: '1', local: '/lan/' }),
      lan: sect('dhcp', false, { interface: 'lan', start: '100', limit: '150', leasetime: '12h' }),
    },
    untangled: {},
    system: {
      cfg_system: sect('system', true, { hostname: 'UnTangled', zonename: 'UTC' }),
    },
  };
}

let db = seed();
/** config → snapshot at first touch since last apply. */
let snapshots: Record<string, Config> = {};
/** config → change tuples since last apply (uci `changes` format-ish). */
let staged: Record<string, unknown[][]> = {};
let anonCounter = 0x90;

export function mockUciReset(): void {
  db = seed();
  snapshots = {};
  staged = {};
}

function deepCopy<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

function touch(config: string): void {
  if (!(config in snapshots)) snapshots[config] = deepCopy(db[config] ?? {});
  staged[config] ??= [];
}

function withMeta(cfg: Config): Record<string, Section> {
  const out: Record<string, Section> = {};
  let i = 0;
  for (const [name, s] of Object.entries(cfg)) {
    out[name] = { ...s, '.name': name, '.index': i++ };
  }
  return out;
}

class MockUbusError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
    this.name = 'UbusError';
  }
}

export function mockUciCall(method: string, params: Record<string, unknown>): unknown {
  const config = String(params.config ?? '');
  switch (method) {
    case 'get': {
      const cfg = db[config];
      if (!cfg) throw new MockUbusError(4, 'Not found');
      const all = withMeta(cfg);
      if (typeof params.section === 'string') {
        const s = all[params.section];
        if (!s) throw new MockUbusError(4, 'Not found');
        return { values: s };
      }
      if (typeof params.type === 'string') {
        const vals: Record<string, Section> = {};
        for (const [n, s] of Object.entries(all)) if (s['.type'] === params.type) vals[n] = s;
        return { values: vals };
      }
      return { values: all };
    }
    case 'set': {
      const cfg = db[config];
      const sid = String(params.section ?? '');
      if (!cfg || !cfg[sid]) throw new MockUbusError(4, 'Not found');
      touch(config);
      const values = (params.values ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(values)) {
        cfg[sid][k] = v;
        staged[config].push(['set', sid, k, v]);
      }
      return {};
    }
    case 'add': {
      db[config] ??= {};
      const cfg = db[config];
      touch(config);
      const name =
        typeof params.name === 'string' && params.name
          ? params.name
          : `cfg${(anonCounter++).toString(16)}`;
      cfg[name] = sect(String(params.type ?? ''), !params.name, {
        ...((params.values ?? {}) as Record<string, unknown>),
      });
      staged[config].push(['add', name, String(params.type ?? '')]);
      return { section: name };
    }
    case 'delete': {
      const cfg = db[config];
      const sid = String(params.section ?? '');
      if (!cfg || !cfg[sid]) throw new MockUbusError(4, 'Not found');
      touch(config);
      const opts = params.options ?? (params.option ? [params.option] : null);
      if (Array.isArray(opts)) {
        for (const o of opts) {
          delete cfg[sid][String(o)];
          staged[config].push(['remove', sid, String(o)]);
        }
      } else {
        delete cfg[sid];
        staged[config].push(['remove', sid]);
      }
      return {};
    }
    case 'order': {
      const cfg = db[config];
      if (!cfg) throw new MockUbusError(4, 'Not found');
      touch(config);
      const order = Array.isArray(params.sections) ? params.sections.map(String) : [];
      const next: Config = {};
      for (const n of order) if (cfg[n]) next[n] = cfg[n];
      for (const [n, s] of Object.entries(cfg)) if (!(n in next)) next[n] = s;
      db[config] = next;
      staged[config].push(['order', order.join(' ')]);
      return {};
    }
    case 'changes': {
      if (config) return { changes: staged[config] ?? [] };
      const all: Record<string, unknown[][]> = {};
      for (const [c, ch] of Object.entries(staged)) if (ch.length) all[c] = ch;
      return { changes: all };
    }
    case 'revert': {
      if (snapshots[config]) db[config] = snapshots[config];
      delete snapshots[config];
      delete staged[config];
      return {};
    }
    case 'apply': {
      const any = Object.values(staged).some((ch) => ch.length);
      if (!any) throw new MockUbusError(5, 'No data');
      snapshots = {};
      staged = {};
      return {};
    }
    case 'confirm':
    case 'rollback':
      // Post-apply snapshots aren't modelled; both settle successfully.
      return {};
    default:
      return {};
  }
}

// ---- package manager fixture (preflight / software screens) ----------------
// Travel baseline: travelmate + WG present, tether/modem drivers NOT — so the
// Internet screen's driver-preflight cards light up in dev.
const mockInstalled = new Set<string>([
  'travelmate', 'wireguard-tools', 'kmod-wireguard', 'luci-proto-wireguard',
  'uhttpd', 'uhttpd-mod-ubus', 'rpcd', 'rpcd-mod-file', 'rpcd-mod-luci',
  'rpcd-mod-iwinfo', 'dnsmasq', 'firewall4', 'untangled-gl',
]);

export function mockPkgExec(command: string, params: unknown[]): { code: number; stdout: string } {
  const cmd = command.split('/').pop() ?? command;
  const args = params.map(String);
  if (cmd === 'apk' && (args.join(' ') === 'list --installed' || args.join(' ') === 'list -I')) {
    return {
      code: 0,
      stdout: [...mockInstalled].map((n) => `${n}-1.0.0-r1 all {${n}} (GPL-2.0)`).join('\n'),
    };
  }
  if (cmd === 'opkg' && args[0] === 'list-installed') {
    return { code: 0, stdout: [...mockInstalled].map((n) => `${n} - 1.0.0-1`).join('\n') };
  }
  if ((cmd === 'apk' && args[0] === 'add') || (cmd === 'opkg' && args[0] === 'install')) {
    for (const p of args.slice(1)) mockInstalled.add(p);
    return { code: 0, stdout: 'OK (mock)' };
  }
  return { code: 0, stdout: '' };
}

// ---- luci.wireguard.getWgInstances fixture ---------------------------------
// Any enabled travel WG interface reports a fresh handshake ~15 s old, so the
// Protect flow can be exercised end-to-end in mock mode.
export function mockWgInstances(): unknown {
  const out: Record<string, unknown> = {};
  const now = Math.floor(Date.now() / 1000);
  for (const [name, s] of Object.entries(db.network ?? {})) {
    if (s['.type'] !== 'interface' || s['proto'] !== 'wireguard') continue;
    if (s['disabled'] === '1') continue;
    out[name] = {
      name,
      public_key: '(hidden)',
      listen_port: 51820,
      peers: [{ name: 'peer', latest_handshake: now - 15, endpoint: '203.0.113.44:51820' }],
    };
  }
  return out;
}

// ---- iwinfo.scan fixture (used by the repeater / switch-network flow) ------
export function mockScan(): unknown {
  const n = (ssid: string, signal: number, enc: Record<string, unknown> | null, bssid: string) => ({
    ssid,
    bssid,
    signal,
    encryption: enc ?? { enabled: false },
  });
  return {
    results: [
      n('MarriottBonvoy', -52, { enabled: false }, '9c:8c:d8:4d:1d:b0'),
      n('MarriottBonvoy', -61, { enabled: false }, '9c:8c:d8:4d:22:41'),
      n('CoffeeCorner Guest', -58, { enabled: true, wpa: [2], authentication: ['psk'] }, '32:a1:04:9e:11:02'),
      n('HomeNet', -70, { enabled: true, wpa: [2, 3], authentication: ['sae', 'psk'] }, '44:d9:e7:21:0a:ab'),
      n('AndroidAP-Krish', -45, { enabled: true, wpa: [2], authentication: ['psk'] }, 'd2:55:91:33:07:1c'),
    ],
  };
}
