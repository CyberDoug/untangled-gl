/**
 * WireGuard profile mapping, naming and UCI staging (travel layer).
 *
 * Model (import/list/delete; connect = Protect state machine, vpnctl.ts):
 *
 *   network.<twgN>              (type interface, proto=wireguard, disabled='1')
 *     private_key, addresses[], mtu?, listen_port?
 *
 *   network.@wireguard_<twgN>[i]   (anonymous, section-type `wireguard_<iface>`)
 *     public_key, preshared_key?, endpoint_host, endpoint_port,
 *     allowed_ips[], persistent_keepalive?, route_allowed_ips='0'
 *
 *   untangled.<twgN>            (type profile)
 *     name, iface, created, dns[]
 *
 * The `twg` prefix marks travel-managed interfaces so a user's own `wg0`
 * (or an upstream `vpnc_*` client from Vpn.svelte) is never touched. The
 * imported interface starts disabled so netifd leaves it down until
 * Protect explicitly brings it up with the firewall state machine engaged.
 *
 * `route_allowed_ips='0'` on the peer: netifd would otherwise install
 * the AllowedIPs routes the moment the interface comes up, which for a
 * full-tunnel profile means the default route moves BEFORE the kill-
 * switch is in place. Protect installs routes under its own control.
 */

import type { SafeParseResult, UciSectionMap, WgProfile } from './types';
import type { UciStageOp } from './ucitxn';
import type { WgConfig } from './wgparse';

/** UCI config file holding travel-layer state (granted in the rpcd ACL). */
export const TRAVEL_CONFIG = 'untangled';

export const WG_IFACE_PREFIX = 'twg';
/** netifd interface names: ≤15, [A-Za-z0-9_]. Reserve headroom. */
const WG_IFACE_RE = new RegExp(`^${WG_IFACE_PREFIX}([0-9]{1,3})$`);
export const WG_PEER_TYPE = (iface: string) => `wireguard_${iface}`;

export const WgProfileNameSchema = {
  safeParse(v: unknown): SafeParseResult<string> {
    const issue = (message: string): SafeParseResult<string> => ({
      success: false,
      error: { issues: [{ path: [], message }] },
    });
    if (typeof v !== 'string') return issue('Give the profile a name');
    const s = v.trim();
    if (!s) return issue('Give the profile a name');
    if (s.length > 48) return issue('Keep the name under 48 characters');
    if (/[\n\r\0]/.test(s)) return issue('Name may not contain line breaks');
    return { success: true, data: s };
  },
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/**
 * Pick the next free `twgN` name. Gap-filling (same policy as uplinks)
 * so delete→import doesn't ratchet forever on constrained flash.
 */
export function nextWgIfaceName(ifaces: UciSectionMap): string {
  let n = 0;
  while (ifaces[`${WG_IFACE_PREFIX}${n}`]) n++;
  return `${WG_IFACE_PREFIX}${n}`;
}

export interface WgSummary {
  address: string[];
  dns: string[];
  endpoint?: string;
  allowedIps: string[];
  fullTunnelV4: boolean;
  fullTunnelV6: boolean;
  peerCount: number;
}

export function summarizeWgConfig(cfg: WgConfig): WgSummary {
  const allowed = cfg.peers.flatMap((p) => p.allowedIps);
  return {
    address: cfg.interface.address,
    dns: cfg.interface.dns,
    endpoint: cfg.peers[0]?.endpoint,
    allowedIps: allowed,
    fullTunnelV4: allowed.includes('0.0.0.0/0'),
    fullTunnelV6: allowed.includes('::/0'),
    peerCount: cfg.peers.length,
  };
}

/**
 * Translate a parsed WG config into UCI stage ops. The caller supplies
 * the already-reserved interface name so a single `applyWithRollback`
 * covers both `network` and `untangled` atomically.
 */
export function wgConfigToUci(name: string, label: string, cfg: WgConfig): UciStageOp[] {
  if (!WG_IFACE_RE.test(name)) {
    throw new Error(`Interface name "${name}" is not travel-managed`);
  }
  const ifaceValues: Record<string, string | string[]> = {
    proto: 'wireguard',
    disabled: '1',
    private_key: cfg.interface.privateKey,
    addresses: cfg.interface.address,
  };
  if (cfg.interface.mtu !== undefined) ifaceValues.mtu = String(cfg.interface.mtu);
  if (cfg.interface.listenPort !== undefined)
    ifaceValues.listen_port = String(cfg.interface.listenPort);

  const ops: UciStageOp[] = [
    { op: 'add', config: 'network', type: 'interface', name, values: ifaceValues },
  ];

  for (const p of cfg.peers) {
    const peerValues: Record<string, string | string[]> = {
      public_key: p.publicKey,
      allowed_ips: p.allowedIps,
      // See file comment — Protect owns route installation.
      route_allowed_ips: '0',
    };
    if (p.presharedKey) peerValues.preshared_key = p.presharedKey;
    if (p.endpoint) {
      const [, host, port] = p.endpoint.match(/^(\[[0-9a-fA-F:]+\]|[^:]+):(\d+)$/)!;
      peerValues.endpoint_host = host.replace(/^\[|\]$/g, '');
      peerValues.endpoint_port = port;
    }
    if (p.persistentKeepalive !== undefined)
      peerValues.persistent_keepalive = String(p.persistentKeepalive);
    ops.push({ op: 'add', config: 'network', type: WG_PEER_TYPE(name), values: peerValues });
  }

  ops.push({
    op: 'add',
    config: TRAVEL_CONFIG,
    type: 'profile',
    name,
    values: {
      name: label,
      iface: name,
      created: String(Math.floor(Date.now() / 1000)),
      ...(cfg.interface.dns.length ? { dns: cfg.interface.dns } : {}),
    },
  });

  return ops;
}

/**
 * Build the WgProfile list by joining `network.*.proto=wireguard`
 * (travel-managed only) with `untangled.@profile` metadata and the
 * interface's peer sections. The private key is NEVER surfaced.
 */
export function mapWgProfiles(
  ifaces: UciSectionMap,
  profiles: UciSectionMap,
  peersByIface: Record<string, UciSectionMap>,
): WgProfile[] {
  const out: WgProfile[] = [];
  for (const s of Object.values(ifaces)) {
    if (s['proto'] !== 'wireguard') continue;
    const iface = s['.name'];
    if (!WG_IFACE_RE.test(iface)) continue;
    const meta = profiles[iface];
    const peers = Object.values(peersByIface[iface] ?? {});
    const allowed = peers.flatMap((p) => list(p['allowed_ips']));
    const first = peers[0];
    const host = str(first?.['endpoint_host']);
    const port = str(first?.['endpoint_port']);
    out.push({
      id: iface,
      name: str(meta?.['name']) || iface,
      interfaceName: iface,
      address: list(s['addresses']),
      dns: list(meta?.['dns']),
      endpoint: host ? `${host}${port ? `:${port}` : ''}` : undefined,
      allowedIps: allowed,
      hasPrivateKey: str(s['private_key']).length > 0,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/**
 * Build the delete op list for a profile: the interface, every
 * `wireguard_<iface>` peer section, and the travel metadata.
 */
export function wgDeleteOps(
  iface: string,
  peers: UciSectionMap,
  hasMeta: boolean,
): UciStageOp[] {
  const ops: UciStageOp[] = [{ op: 'delete', config: 'network', section: iface }];
  for (const p of Object.values(peers)) {
    ops.push({ op: 'delete', config: 'network', section: p['.name'] });
  }
  if (hasMeta) ops.push({ op: 'delete', config: TRAVEL_CONFIG, section: iface });
  return ops;
}
