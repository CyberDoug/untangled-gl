/**
 * Strict WireGuard client-config parser.
 * Security requirements (carried over from RoamWrt PRD §7, threat T-05):
 *  - Max 16KB input.
 *  - Allowlist of keys per section; unknown keys → error.
 *  - REJECT PreUp/PostUp/PreDown/PostDown/SaveConfig outright.
 *  - Validate value formats (base64 keys, host:port, CIDR lists).
 *  - Never execute anything.
 *
 * Validation is hand-rolled (this repo has no runtime deps; see validate.ts
 * for the same convention in upstream code).
 */

export const WG_MAX_BYTES = 16 * 1024;

const B64_KEY = /^[A-Za-z0-9+/]{43}=$/;
const CIDR =
  /^((25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(3[0-2]|[12]?\d)|([0-9a-fA-F:]+)\/(12[0-8]|1[01]\d|\d?\d))$/;
const HOSTPORT = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/;

const FORBIDDEN = new Set([
  'preup',
  'postup',
  'predown',
  'postdown',
  'saveconfig',
  'table',
  'fwmark', // netifd handles routing; don't let config override
]);

const INTERFACE_KEYS = new Set(['privatekey', 'address', 'dns', 'mtu', 'listenport']);
const PEER_KEYS = new Set([
  'publickey',
  'presharedkey',
  'endpoint',
  'allowedips',
  'persistentkeepalive',
]);

export interface WgInterface {
  privateKey: string;
  address: string[];
  dns: string[];
  mtu?: number;
  listenPort?: number;
}

export interface WgPeer {
  publicKey: string;
  presharedKey?: string;
  endpoint?: string;
  allowedIps: string[];
  persistentKeepalive?: number;
}

export interface WgConfig {
  interface: WgInterface;
  peers: WgPeer[];
}

export interface WgParseResult {
  ok: boolean;
  config?: WgConfig;
  errors: string[];
  /** Keys that were recognized but intentionally not applied (informational). */
  warnings: string[];
}

function intInRange(v: number | undefined, min: number, max: number): boolean {
  return v === undefined || (Number.isInteger(v) && v >= min && v <= max);
}

/** Semantic validation of the assembled config; returns error strings. */
function validateWgConfig(cfg: WgConfig): string[] {
  const errors: string[] = [];
  const i = cfg.interface;
  if (!B64_KEY.test(i.privateKey)) errors.push('PrivateKey must be a 44-char base64 string');
  if (i.address.length < 1) errors.push('Address is required (at least one CIDR)');
  for (const a of i.address) if (!CIDR.test(a)) errors.push(`Address must be CIDR ("${a}")`);
  if (!intInRange(i.mtu, 576, 9000)) errors.push('MTU must be an integer between 576 and 9000');
  if (!intInRange(i.listenPort, 1, 65535)) errors.push('ListenPort must be 1-65535');

  if (cfg.peers.length > 16) errors.push('Too many peers (max 16)');
  cfg.peers.forEach((p, n) => {
    const at = cfg.peers.length > 1 ? ` (peer ${n + 1})` : '';
    if (!B64_KEY.test(p.publicKey))
      errors.push(`PublicKey must be a 44-char base64 string${at}`);
    if (p.presharedKey !== undefined && !B64_KEY.test(p.presharedKey))
      errors.push(`PresharedKey must be a 44-char base64 string${at}`);
    if (p.endpoint !== undefined && !HOSTPORT.test(p.endpoint))
      errors.push(`Endpoint must be host:port${at}`);
    if (p.allowedIps.length < 1) errors.push(`AllowedIPs is required${at}`);
    for (const a of p.allowedIps)
      if (!CIDR.test(a)) errors.push(`AllowedIPs must be CIDR ("${a}")${at}`);
    if (!intInRange(p.persistentKeepalive, 0, 65535))
      errors.push(`PersistentKeepalive must be 0-65535${at}`);
  });
  return errors;
}

export function parseWireGuardConfig(input: string): WgParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (new TextEncoder().encode(input).length > WG_MAX_BYTES) {
    return { ok: false, errors: [`Config exceeds ${WG_MAX_BYTES} bytes`], warnings };
  }

  type Section = { kind: 'interface' | 'peer'; data: Record<string, string[]> };
  const sections: Section[] = [];
  let current: Section | null = null;

  const lines = input.split(/\r?\n/);
  for (let ln = 0; ln < lines.length; ln++) {
    const raw = lines[ln];
    const line = raw.replace(/[#;].*$/, '').trim();
    if (!line) continue;

    const sec = line.match(/^\[(\w+)\]$/);
    if (sec) {
      const name = sec[1].toLowerCase();
      if (name === 'interface') current = { kind: 'interface', data: {} };
      else if (name === 'peer') current = { kind: 'peer', data: {} };
      else {
        errors.push(`Line ${ln + 1}: unsupported section [${sec[1]}]`);
        current = null;
        continue;
      }
      sections.push(current);
      continue;
    }

    const kv = line.match(/^([A-Za-z]+)\s*=\s*(.+)$/);
    if (!kv) {
      errors.push(`Line ${ln + 1}: cannot parse "${truncate(raw)}"`);
      continue;
    }
    if (!current) {
      errors.push(`Line ${ln + 1}: key outside of a section`);
      continue;
    }
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();

    if (FORBIDDEN.has(key)) {
      errors.push(
        `Line ${ln + 1}: "${kv[1]}" is not permitted (script hooks and routing overrides are rejected for safety)`,
      );
      continue;
    }
    const allowed = current.kind === 'interface' ? INTERFACE_KEYS : PEER_KEYS;
    if (!allowed.has(key)) {
      errors.push(`Line ${ln + 1}: unknown ${current.kind} option "${kv[1]}"`);
      continue;
    }
    (current.data[key] ??= []).push(val);
  }

  const ifaceSec = sections.find((s) => s.kind === 'interface');
  const peerSecs = sections.filter((s) => s.kind === 'peer');
  if (!ifaceSec) errors.push('Missing [Interface] section');
  if (peerSecs.length === 0) errors.push('Missing [Peer] section');

  if (errors.length) return { ok: false, errors, warnings };

  const csv = (xs?: string[]) =>
    (xs ?? []).flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean));
  const num = (xs?: string[]) => (xs ? Number(xs[0]) : undefined);

  const config: WgConfig = {
    interface: {
      privateKey: ifaceSec!.data.privatekey?.[0] ?? '',
      address: csv(ifaceSec!.data.address),
      dns: csv(ifaceSec!.data.dns),
      mtu: num(ifaceSec!.data.mtu),
      listenPort: num(ifaceSec!.data.listenport),
    },
    peers: peerSecs.map((p) => ({
      publicKey: p.data.publickey?.[0] ?? '',
      presharedKey: p.data.presharedkey?.[0],
      endpoint: p.data.endpoint?.[0],
      allowedIps: csv(p.data.allowedips),
      persistentKeepalive: num(p.data.persistentkeepalive),
    })),
  };

  const semantic = validateWgConfig(config);
  if (semantic.length) return { ok: false, errors: semantic, warnings };

  // Informational: full-tunnel vs split
  const full = config.peers.some((p) => p.allowedIps.includes('0.0.0.0/0'));
  if (!full) {
    warnings.push(
      'AllowedIPs does not include 0.0.0.0/0 — this profile will NOT route all IPv4 traffic through the VPN.',
    );
  }
  const full6 = config.peers.some((p) => p.allowedIps.some((a) => a === '::/0'));
  if (!full6) {
    warnings.push(
      'AllowedIPs does not include ::/0 — IPv6 traffic will be BLOCKED in Protected mode (not tunneled).',
    );
  }

  return { ok: true, config, errors: [], warnings };
}

function truncate(s: string, n = 60): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}
