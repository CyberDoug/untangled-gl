/**
 * Saved-uplink mapping + input validation (Travelmate model).
 *
 * Travelmate's model (verified from luci-app-travelmate stations.js on
 * real hardware, RoamWrt 2026-12-07): each uplink is a PAIR of UCI
 * sections —
 *
 *   wireless.<trm_uplinkN>  (type wifi-iface, mode=sta, network=<trm_iface>, disabled='1')
 *     device, ssid, bssid?, encryption, key|password, …
 *
 *   travelmate.@uplink[i]   (anonymous)
 *     device, ssid, bssid?, enabled, opensta?, macaddr?, revive?, vpn?,
 *     con_start?, con_end?, …
 *
 * The two are joined on (device, ssid, normalised bssid). Priority is
 * the order of wifi-iface sections in /etc/config/wireless.
 *
 * On a radioless target /etc/config/wireless may not exist; `uci get
 * wireless` returns status 4 and `uci add wireless …` fails. In that
 * case we fall back to listing travelmate.uplink alone (read-only) and
 * the UI disables add/join.
 */

import type {
  SafeParseResult,
  SavedUplink,
  SchemaIssue,
  UciSectionMap,
  WifiBand,
  WifiEncryption,
} from './types';

export const DEFAULT_TRM_IFACE = 'trm_wwan';

const normBssid = (b?: unknown): string =>
  typeof b === 'string' && b ? b.toUpperCase() : '';

function bandFromDevice(name: string, radios: UciSectionMap): WifiBand {
  const r = radios[name];
  const b = typeof r?.['band'] === 'string' ? (r['band'] as string) : '';
  if (b === '2g' || b === '5g' || b === '6g') return b;
  // Older configs use `hwmode` 11a/11g.
  const hw = typeof r?.['hwmode'] === 'string' ? (r['hwmode'] as string) : '';
  if (hw.includes('a')) return '5g';
  if (hw.includes('g') || hw.includes('b')) return '2g';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Encryption description (ported from RoamWrt mappers.ts)
// ---------------------------------------------------------------------------

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : String(v ?? ''));

interface EncryptionStruct {
  enabled: boolean;
  wpa?: number[];
  authentication?: string[];
  ciphers?: string[];
  wep?: unknown[];
}

export function describeEncryption(enc: EncryptionStruct | undefined): WifiEncryption {
  if (!enc || enc.enabled === false || (Array.isArray(enc.wep) && enc.wep.length)) {
    return {
      enabled: !!enc?.enabled,
      description: enc?.enabled ? 'WEP (insecure)' : 'Open',
      wpa: [],
      authentication: [],
      ciphers: [],
    };
  }
  const wpa: number[] = Array.isArray(enc.wpa) ? enc.wpa.map(Number) : [];
  const auth: string[] = arr(enc.authentication).map((x) => str(x));
  const ciphers: string[] = arr(enc.ciphers).map((x) => str(x));
  let desc = 'Encrypted';
  if (auth.includes('sae')) desc = wpa.includes(2) ? 'WPA2/WPA3 Mixed' : 'WPA3 SAE';
  else if (auth.includes('psk') || auth.includes('psk2') || auth.includes('psk-mixed')) {
    desc = wpa.includes(3) ? 'WPA2/WPA3 PSK' : wpa.includes(2) ? 'WPA2 PSK' : 'WPA PSK';
  } else if (auth.includes('owe')) desc = 'OWE (Enhanced Open)';
  else if (auth.includes('8021x') || auth.includes('wpa')) desc = 'WPA Enterprise';
  if (ciphers.length) desc += ` (${ciphers.map((c) => c.toUpperCase()).join('/')})`;
  return { enabled: true, description: desc, wpa, authentication: auth, ciphers };
}

/** Parse UCI `option encryption 'sae-mixed'` style string into a struct. */
export function parseUciEncryption(v: unknown): EncryptionStruct {
  const s = typeof v === 'string' ? v : '';
  if (!s || s === 'none') return { enabled: false };
  const enc: Required<Omit<EncryptionStruct, 'wep'>> = {
    enabled: true,
    wpa: [],
    authentication: [],
    ciphers: [],
  };
  if (s.startsWith('sae')) {
    enc.wpa = s.includes('mixed') ? [2, 3] : [3];
    enc.authentication = ['sae'];
  } else if (s.startsWith('psk2')) {
    enc.wpa = [2];
    enc.authentication = ['psk'];
  } else if (s.startsWith('psk-mixed')) {
    enc.wpa = [1, 2];
    enc.authentication = ['psk-mixed'];
  } else if (s.startsWith('psk')) {
    enc.wpa = [1];
    enc.authentication = ['psk'];
  } else if (s.startsWith('owe')) {
    enc.authentication = ['owe'];
  } else if (s.startsWith('wpa')) {
    enc.authentication = ['8021x'];
  }
  if (s.includes('+ccmp') || s.includes('+aes')) enc.ciphers.push('ccmp');
  if (s.includes('+tkip')) enc.ciphers.push('tkip');
  return enc;
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

export interface UplinkConfigRaw {
  trmIface: string;
  radios: UciSectionMap;
  wifiIfaces: UciSectionMap;
  tmUplinks: UciSectionMap;
}

/** Build the SavedUplink list by joining wireless + travelmate. */
export function mapSavedUplinks(raw: UplinkConfigRaw): SavedUplink[] {
  const tmBySig = new Map<string, Record<string, unknown>>();
  for (const t of Object.values(raw.tmUplinks)) {
    const sig = `${t['device']}\u0000${t['ssid']}\u0000${normBssid(t['bssid'])}`;
    tmBySig.set(sig, t);
  }

  const stas = Object.values(raw.wifiIfaces)
    .filter((s) => s['mode'] === 'sta' && s['network'] === raw.trmIface)
    .sort((a, b) => a['.index'] - b['.index']);

  if (stas.length > 0) {
    return stas.map((w, i) => {
      const sig = `${w['device']}\u0000${w['ssid']}\u0000${normBssid(w['bssid'])}`;
      const t = tmBySig.get(sig) ?? {};
      return {
        id: w['.name'],
        ssid: String(w['ssid'] ?? ''),
        bssid: normBssid(w['bssid']) || undefined,
        device: String(w['device'] ?? ''),
        band: bandFromDevice(String(w['device'] ?? ''), raw.radios),
        encryption: describeEncryption(parseUciEncryption(w['encryption'])),
        enabled: t['enabled'] === '1',
        priority: i + 1,
        lastSeen:
          typeof t['con_end'] === 'string'
            ? t['con_end']
            : typeof t['con_start'] === 'string'
              ? t['con_start']
              : undefined,
      };
    });
  }

  // No wireless config → list travelmate uplinks alone (read-only).
  return Object.values(raw.tmUplinks)
    .sort((a, b) => a['.index'] - b['.index'])
    .map((t, i) => ({
      id: t['.name'],
      ssid: String(t['ssid'] ?? ''),
      bssid: normBssid(t['bssid']) || undefined,
      device: String(t['device'] ?? ''),
      band: 'unknown' as const,
      encryption: describeEncryption(parseUciEncryption(undefined)),
      enabled: t['enabled'] === '1',
      priority: i + 1,
      lastSeen: typeof t['con_end'] === 'string' ? t['con_end'] : undefined,
    }));
}

// ---------------------------------------------------------------------------
// Input validation (hand-rolled; zod-compatible safeParse surface)
// ---------------------------------------------------------------------------

/** Encryptions we support in v1 (PSK/SAE/open). 802.1X deferred. */
export interface EncryptionChoice {
  value: 'none' | 'sae' | 'sae-mixed' | 'psk2' | 'psk-mixed' | 'owe';
  label: string;
  open: boolean;
}

export const ENCRYPTION_CHOICES: readonly EncryptionChoice[] = [
  { value: 'none', label: 'Open (no password)', open: true },
  { value: 'sae', label: 'WPA3 Personal (SAE)', open: false },
  { value: 'sae-mixed', label: 'WPA2/WPA3 Personal mixed', open: false },
  { value: 'psk2', label: 'WPA2 Personal (PSK)', open: false },
  { value: 'psk-mixed', label: 'WPA/WPA2 Personal mixed', open: false },
  { value: 'owe', label: 'Enhanced Open (OWE)', open: true },
] as const;

export type EncryptionValue = EncryptionChoice['value'];

export interface UplinkInput {
  ssid: string;
  bssid?: string;
  device: string;
  encryption: EncryptionValue;
  key?: string;
  /** MAC this router presents to the network (hotel portals grant per-MAC).
   *  Absent = the radio's factory MAC. */
  macaddr?: string;
}

const MAC_RE = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/;
const DEVICE_RE = /^radio[0-9]+$/;

/** Random locally-administered unicast MAC (bit 1 of byte 0 set, bit 0 clear). */
export function randomMac(): string {
  const b = Array.from({ length: 6 }, () => Math.floor(Math.random() * 256));
  b[0] = (b[0] & 0xfc) | 0x02;
  return b.map((x) => x.toString(16).padStart(2, '0')).join(':');
}

export const UplinkInputSchema = {
  /** `requireKey:false` is for edit flows where a blank key means "keep the
   *  stored one" — every other rule still applies. */
  safeParse(v: unknown, opts: { requireKey?: boolean } = {}): SafeParseResult<UplinkInput> {
    const requireKey = opts.requireKey !== false;
    const issues: SchemaIssue[] = [];
    const o = (v ?? {}) as Record<string, unknown>;

    const ssid = typeof o.ssid === 'string' ? o.ssid : '';
    if (!ssid) issues.push({ path: ['ssid'], message: 'SSID is required' });
    else if (new TextEncoder().encode(ssid).length > 32)
      issues.push({ path: ['ssid'], message: 'SSID must be ≤ 32 bytes (UTF-8)' });

    const bssid = typeof o.bssid === 'string' ? o.bssid : undefined;
    if (bssid !== undefined && !MAC_RE.test(bssid))
      issues.push({ path: ['bssid'], message: 'Invalid MAC address' });

    const device = typeof o.device === 'string' ? o.device : '';
    if (!DEVICE_RE.test(device))
      issues.push({ path: ['device'], message: 'Radio must be like "radio0"' });

    const encryption = o.encryption as EncryptionValue;
    const choice = ENCRYPTION_CHOICES.find((c) => c.value === encryption);
    if (!choice) issues.push({ path: ['encryption'], message: 'Unsupported encryption' });

    const macaddr = typeof o.macaddr === 'string' && o.macaddr ? o.macaddr : undefined;
    if (macaddr !== undefined && !MAC_RE.test(macaddr))
      issues.push({ path: ['macaddr'], message: 'Invalid MAC address' });

    const key = typeof o.key === 'string' ? o.key : undefined;
    if (key !== undefined && (key.length < 8 || key.length > 63))
      issues.push({ path: ['key'], message: 'Password must be 8-63 characters' });
    if (choice && !choice.open && !key && requireKey)
      issues.push({ path: ['key'], message: 'Password required for this encryption mode' });
    if (choice && choice.open && key)
      issues.push({ path: ['key'], message: 'Open/OWE networks do not use a password' });

    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: { ssid, bssid, device, encryption, key, macaddr } };
  },
};

/** Allocate the next free `trm_uplinkN` section name (gap-filling). */
export function nextUplinkName(wifiIfaces: UciSectionMap): string {
  let n = 1;
  while (wifiIfaces[`trm_uplink${n}`]) n++;
  return `trm_uplink${n}`;
}

/**
 * Compute the full `wireless` section-name order after moving the given
 * STA-iface ids into `newOrder`, keeping all non-STA sections (wifi-device,
 * AP ifaces, etc.) at their original relative positions. Travelmate's
 * priority is determined by wifi-iface order in /etc/config/wireless,
 * so `uci order` must receive EVERY section name, not just the STAs.
 */
export function computeWirelessOrder(
  radios: UciSectionMap,
  wifiIfaces: UciSectionMap,
  trmIface: string,
  newOrder: string[],
): string[] {
  const all = [...Object.values(radios), ...Object.values(wifiIfaces)].sort(
    (a, b) => a['.index'] - b['.index'],
  );
  const isSta = (s: Record<string, unknown>) =>
    s['.type'] === 'wifi-iface' && s['mode'] === 'sta' && s['network'] === trmIface;
  const staSet = new Set(all.filter(isSta).map((s) => s['.name']));
  if (newOrder.length !== staSet.size || !newOrder.every((n) => staSet.has(n))) {
    throw new Error('reorder: id list does not match current STA set');
  }
  const queue = [...newOrder];
  return all.map((s) => (isSta(s) ? queue.shift()! : s['.name']));
}

/** Pick a sensible UCI `encryption` value from an iwinfo scan result. */
export function encryptionFromScan(enc: {
  enabled: boolean;
  wpa?: readonly number[];
  authentication?: readonly string[];
}): EncryptionValue {
  if (!enc.enabled) return 'none';
  const wpa = enc.wpa ?? [];
  const auth = enc.authentication ?? [];
  if (auth.includes('owe')) return 'owe';
  if (auth.includes('sae')) return wpa.includes(2) ? 'sae-mixed' : 'sae';
  if (wpa.includes(2)) return wpa.includes(1) ? 'psk-mixed' : 'psk2';
  if (wpa.includes(3)) return 'sae';
  // Enterprise/802.1X not supported in v1 — fall through to psk2 so the
  // user is prompted and can bail out.
  return 'psk2';
}

/** True if an identical (device, ssid, bssid?) STA already exists. */
export function isDuplicateUplink(
  wifiIfaces: UciSectionMap,
  input: Pick<UplinkInput, 'device' | 'ssid' | 'bssid'>,
): boolean {
  const b = normBssid(input.bssid);
  return Object.values(wifiIfaces).some(
    (s) =>
      s['mode'] === 'sta' &&
      s['device'] === input.device &&
      s['ssid'] === input.ssid &&
      (!b || normBssid(s['bssid']) === b),
  );
}
