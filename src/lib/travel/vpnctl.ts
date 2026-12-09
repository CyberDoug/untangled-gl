/**
 * Connect/Protect state machine — pure functions.
 *
 * Given snapshots of the current `firewall` / `dhcp` / `untangled` UCI
 * state and a target profile, produce the exact `UciStageOp[]` to stage.
 * Nothing here performs I/O. The caller feeds these to
 * `applyWithRollback()` (ucitxn.ts) as a single transaction.
 *
 * Everything is **idempotent**: calling `protectOps` while already in
 * `protected` on the same profile yields an op-list that
 * `applyWithRollback` will see as a zero-diff and early-exit.
 *
 * Normative behaviour (states, invariants, green-badge criteria) was
 * designed and tested in RoamWrt threat-model.md §4 / rpc-capabilities.md
 * §2.6.1; this file is the implementation contract. UX honesty rule: a
 * green/"protected" indicator requires verified WG handshake + verified
 * kill-switch ruleset + verified default route — never config intent
 * alone (`readVpnIntent` only supplies the intent + kill-switch legs).
 */

import type { UciSectionMap, WgProfile } from './types';
import type { UciStageOp } from './ucitxn';
import { TRAVEL_CONFIG, WG_IFACE_PREFIX } from './wgprofiles';

// Named sections the travel layer owns in /etc/config/firewall. Named
// (not anon) so they can be found deterministically on Disconnect /
// Hotel-exit and so a second Protect() is a `set` not a duplicate `add`.
export const FW_WG_ZONE = 'ut_wg';
export const FW_WG_FWD = 'ut_wg_fwd';
export const FW_HOTEL_FWD = 'ut_hotel_fwd';
export const FW_BLOCK6 = 'ut_wg_block6';

/** Section names this module may touch in `firewall` all share this prefix. */
export const FW_OWNED_PREFIX = 'ut_';

// Named section the travel layer owns in /etc/config/untangled (type `vpn`).
export const VPN_SECTION = 'vpn';

export const HOTEL_LOGIN_DEFAULT_SEC = 10 * 60;
export const HOTEL_LOGIN_MAX_SEC = 30 * 60;

export interface FwState {
  zones: UciSectionMap;
  forwardings: UciSectionMap;
  rules: UciSectionMap;
}

export interface DhcpState {
  /** `dhcp.@dnsmasq[0]` section (if present). */
  dnsmasq?: UciSectionMap[string];
}

export interface TravelVpnState {
  /** `untangled.vpn` section (type `vpn`), if present. */
  section?: UciSectionMap[string];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/**
 * `uci get firewall type=forwarding` → does any `src=lan dest=wan`
 * forward exist? This is a kill-switch verification leg: with the
 * scoped ACL there is no `firewall` ubus object, so an nft dump isn't
 * available — UCI forwarding state is the honest proxy.
 */
export function hasLanWanForward(forwardings: UciSectionMap): boolean {
  return Object.values(forwardings).some(
    (f) => str(f['src']) === 'lan' && str(f['dest']) === 'wan',
  );
}

/** Return the section-ids of every `src=lan dest=wan` forwarding. */
function lanWanForwardSections(forwardings: UciSectionMap): string[] {
  return Object.values(forwardings)
    .filter((f) => str(f['src']) === 'lan' && str(f['dest']) === 'wan')
    .map((f) => f['.name']);
}

/** Does the profile route all v6 egress (`::/0` in AllowedIPs)? */
export function profileRoutesV6(profile: WgProfile): boolean {
  return profile.allowedIps.some((a) => a === '::/0' || a === '::0/0');
}

/**
 * Idempotent "ensure a named section with these values": `set` if a
 * section with that `.name` already exists, otherwise `add` with that
 * name. The caller is responsible for passing the right `type`.
 */
function ensure(
  config: string,
  type: string,
  name: string,
  values: Record<string, string | string[]>,
  existing: UciSectionMap,
): UciStageOp {
  return name in existing
    ? { op: 'set', config, section: name, values }
    : { op: 'add', config, type, name, values };
}

/**
 * Build the staged op list for the `OFF → CONNECTING` transition.
 *
 * The caller MUST feed this to `applyWithRollback()` as a single
 * transaction so the `lan→wan` delete and `route_allowed_ips='1'` land
 * atomically — never a window with neither default route nor kill-switch.
 */
export function protectOps(
  profile: WgProfile,
  peerSections: UciSectionMap,
  fw: FwState,
  dhcp: DhcpState,
  tv: TravelVpnState,
  nowSec: number,
): UciStageOp[] {
  const iface = profile.interfaceName;
  if (!iface.startsWith(WG_IFACE_PREFIX)) {
    throw new Error(`Refusing to engage Protect on non-travel interface '${iface}'`);
  }

  const ops: UciStageOp[] = [];

  // 1a. ut_wg zone
  ops.push(
    ensure(
      'firewall',
      'zone',
      FW_WG_ZONE,
      {
        name: FW_WG_ZONE,
        network: [iface],
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT',
        masq: '1',
        mtu_fix: '1',
      },
      fw.zones,
    ),
  );

  // 1b. lan → ut_wg forwarding
  ops.push(
    ensure(
      'firewall',
      'forwarding',
      FW_WG_FWD,
      { src: 'lan', dest: FW_WG_ZONE },
      fw.forwardings,
    ),
  );

  // 1c. Delete every lan → wan forwarding section. On stock HW this is
  // a single anonymous section; on a target that already engaged once
  // there will be none; on a target where someone added a second one,
  // delete all of them. Record the fact we deleted *any* so Disconnect
  // knows to put exactly one back.
  const lanWan = lanWanForwardSections(fw.forwardings);
  for (const sid of lanWan) {
    ops.push({ op: 'delete', config: 'firewall', section: sid });
  }

  // 1d. v6 egress block (unless profile routes ::/0). Scoped dest='wan'
  // so Hotel-login's temporary lan→wan forward doesn't open v6.
  if (!profileRoutesV6(profile)) {
    ops.push(
      ensure(
        'firewall',
        'rule',
        FW_BLOCK6,
        {
          name: FW_BLOCK6,
          src: 'lan',
          dest: 'wan',
          family: 'ipv6',
          proto: 'all',
          target: 'REJECT',
        },
        fw.rules,
      ),
    );
  } else if (FW_BLOCK6 in fw.rules) {
    // Switching from a v4-only profile to a dual-stack one.
    ops.push({ op: 'delete', config: 'firewall', section: FW_BLOCK6 });
  }

  // 1e. Pin dnsmasq upstream to the profile's WG DNS. Snapshot the
  // original noresolv/server first so Disconnect can restore. Only
  // snapshot if we haven't already (idempotent across re-Protect).
  const dm = dhcp.dnsmasq;
  const dmSid = dm?.['.name'];
  const prev = tv.section;
  const haveSnapshot =
    typeof prev?.['saved_dns_noresolv'] === 'string' ||
    Array.isArray(prev?.['saved_dns_server']);
  if (profile.dns.length > 0 && dmSid) {
    ops.push({
      op: 'set',
      config: 'dhcp',
      section: dmSid,
      values: { noresolv: '1', server: profile.dns },
    });
  }

  // 1f. Record intent in untangled.vpn (survives reboot → fail-closed).
  const vpnValues: Record<string, string | string[]> = {
    mode: 'protected',
    profile: iface,
    since: String(nowSec),
    had_lan_wan_fwd: lanWan.length > 0 ? '1' : str(prev?.['had_lan_wan_fwd']) || '0',
    hotel_until: '',
  };
  if (!haveSnapshot && dmSid) {
    vpnValues.saved_dns_noresolv = str(dm?.['noresolv']) || '0';
    vpnValues.saved_dns_server = list(dm?.['server']);
  }
  ops.push(
    ensure(TRAVEL_CONFIG, 'vpn', VPN_SECTION, vpnValues, prev ? { [VPN_SECTION]: prev } : {}),
  );

  // 3. Enable the interface. `set disabled` to '0' — netifd treats
  // absence/'0' the same; '0' is a `set` so it's idempotent.
  ops.push({
    op: 'set',
    config: 'network',
    section: iface,
    values: { disabled: '0' },
  });

  // 4. Flip every peer's route_allowed_ips → '1' so netifd installs the
  // AllowedIPs routes (default route for a full-tunnel profile) in the
  // SAME txn as 1c.
  for (const p of Object.values(peerSections)) {
    ops.push({
      op: 'set',
      config: 'network',
      section: p['.name'],
      values: { route_allowed_ips: '1' },
    });
  }

  return ops;
}

/**
 * Build the staged op list for the `* → OFF` transition (user
 * explicitly chose "VPN Off", double-confirmed).
 *
 * Inverse of `protectOps`: restores `lan→wan` forwarding, dnsmasq,
 * disables the interface, and clears `untangled.vpn.mode`.
 */
export function disconnectOps(
  activeIface: string | undefined,
  peerSections: UciSectionMap,
  fw: FwState,
  dhcp: DhcpState,
  tv: TravelVpnState,
): UciStageOp[] {
  const ops: UciStageOp[] = [];
  const prev = tv.section;

  // Re-add lan→wan forwarding (anonymous — matches stock layout). Only
  // if (a) we recorded that one existed before, and (b) none exists now.
  const hadLanWan = str(prev?.['had_lan_wan_fwd']) === '1';
  if (hadLanWan && !hasLanWanForward(fw.forwardings)) {
    ops.push({
      op: 'add',
      config: 'firewall',
      type: 'forwarding',
      values: { src: 'lan', dest: 'wan' },
    });
  }

  // Drop the ut_wg zone/forwarding/rule/hotel-fwd if present.
  for (const [name, map] of [
    [FW_WG_FWD, fw.forwardings],
    [FW_HOTEL_FWD, fw.forwardings],
    [FW_WG_ZONE, fw.zones],
    [FW_BLOCK6, fw.rules],
  ] as const) {
    if (name in map) ops.push({ op: 'delete', config: 'firewall', section: name });
  }

  // Restore dnsmasq.
  const dmSid = dhcp.dnsmasq?.['.name'];
  if (
    dmSid &&
    (typeof prev?.['saved_dns_noresolv'] === 'string' ||
      Array.isArray(prev?.['saved_dns_server']))
  ) {
    const noresolv = str(prev?.['saved_dns_noresolv']);
    const server = list(prev?.['saved_dns_server']);
    const values: Record<string, string | string[]> = {};
    if (noresolv === '1') values.noresolv = '1';
    if (server.length) values.server = server;
    // Clear noresolv/server when the saved state had neither — delete
    // the options rather than setting empty.
    if (Object.keys(values).length) {
      ops.push({ op: 'set', config: 'dhcp', section: dmSid, values });
    }
    const toDelete: string[] = [];
    if (noresolv !== '1') toDelete.push('noresolv');
    if (!server.length) toDelete.push('server');
    if (toDelete.length) {
      ops.push({ op: 'delete', config: 'dhcp', section: dmSid, options: toDelete });
    }
  }

  // Disable the interface + reset peers to route_allowed_ips='0'.
  if (activeIface) {
    ops.push({
      op: 'set',
      config: 'network',
      section: activeIface,
      values: { disabled: '1' },
    });
    for (const p of Object.values(peerSections)) {
      ops.push({
        op: 'set',
        config: 'network',
        section: p['.name'],
        values: { route_allowed_ips: '0' },
      });
    }
  }

  // Clear untangled.vpn (keep the section; mode='off', drop snapshot).
  if (prev) {
    ops.push({
      op: 'set',
      config: TRAVEL_CONFIG,
      section: VPN_SECTION,
      values: { mode: 'off', profile: '', since: '', hotel_until: '', had_lan_wan_fwd: '0' },
    });
    ops.push({
      op: 'delete',
      config: TRAVEL_CONFIG,
      section: VPN_SECTION,
      options: ['saved_dns_noresolv', 'saved_dns_server'],
    });
  } else {
    ops.push(ensure(TRAVEL_CONFIG, 'vpn', VPN_SECTION, { mode: 'off' }, {}));
  }

  return ops;
}

/**
 * Enter Hotel-login mode: temporarily re-add `lan→wan` as a NAMED
 * forwarding so exit can find it, and record the router-side expiry.
 * Does NOT remove the kill-switch zone/rule — v6 stays blocked (1d).
 */
export function hotelLoginEnterOps(
  fw: FwState,
  tv: TravelVpnState,
  nowSec: number,
  windowSec: number,
): UciStageOp[] {
  const w = Math.min(Math.max(60, Math.floor(windowSec)), HOTEL_LOGIN_MAX_SEC);
  const ops: UciStageOp[] = [
    ensure(
      'firewall',
      'forwarding',
      FW_HOTEL_FWD,
      { src: 'lan', dest: 'wan' },
      fw.forwardings,
    ),
    ensure(
      TRAVEL_CONFIG,
      'vpn',
      VPN_SECTION,
      { mode: 'hotel_login', hotel_until: String(nowSec + w) },
      tv.section ? { [VPN_SECTION]: tv.section } : {},
    ),
  ];
  return ops;
}

/** Exit Hotel-login: delete the named forward and clear expiry. */
export function hotelLoginExitOps(fw: FwState, tv: TravelVpnState): UciStageOp[] {
  const ops: UciStageOp[] = [];
  if (FW_HOTEL_FWD in fw.forwardings) {
    ops.push({ op: 'delete', config: 'firewall', section: FW_HOTEL_FWD });
  }
  ops.push(
    ensure(
      TRAVEL_CONFIG,
      'vpn',
      VPN_SECTION,
      { mode: 'protected', hotel_until: '' },
      tv.section ? { [VPN_SECTION]: tv.section } : {},
    ),
  );
  return ops;
}

/**
 * Read `untangled.vpn` → derived mode + metadata for the status card.
 * (The caller feeds `mode`/`fwKillSwitchActive` into the status
 * derivation together with live handshake + route checks.)
 */
export function readVpnIntent(
  tv: TravelVpnState,
  fw: FwState,
): {
  mode: 'off' | 'connecting' | 'protected' | 'failed' | 'hotel_login';
  profile?: string;
  hotelUntil?: number;
  fwKillSwitchActive: boolean;
} {
  const s = tv.section;
  const mode = str(s?.['mode']);
  const hotel = Number(str(s?.['hotel_until'])) || undefined;
  const killSwitch = !hasLanWanForward(fw.forwardings);
  const known = ['off', 'connecting', 'protected', 'failed', 'hotel_login'] as const;
  return {
    mode: (known as readonly string[]).includes(mode)
      ? (mode as (typeof known)[number])
      : 'off',
    profile: str(s?.['profile']) || undefined,
    hotelUntil: hotel,
    // Hotel-login intentionally re-opens lan→wan; don't call that
    // "kill-switch inactive" in the threat sense — the mode encodes it.
    fwKillSwitchActive: mode === 'hotel_login' ? false : killSwitch,
  };
}

/**
 * Sanity: every `firewall` section name in `ops` that this module
 * creates/deletes is travel-owned (named `ut_*`) or is one of the
 * `lan→wan` forwarding sections we were explicitly given. Guards
 * against a bug staging a delete on an unrelated zone/rule.
 */
export function assertFirewallOpScope(ops: UciStageOp[], fw: FwState): void {
  const lanWan = new Set(lanWanForwardSections(fw.forwardings));
  for (const o of ops) {
    if (!('config' in o) || o.config !== 'firewall') continue;
    const sect =
      o.op === 'delete' ? o.section : o.op === 'add' ? o.name : o.op === 'set' ? o.section : '';
    if (!sect) continue;
    if (sect.startsWith(FW_OWNED_PREFIX)) continue;
    if (o.op === 'delete' && lanWan.has(sect)) continue;
    if (o.op === 'add' && o.type === 'forwarding' && !o.name) continue; // disconnect's anon re-add
    throw new Error(
      `firewall op escapes travel-layer scope: ${o.op} ${sect} — refusing to stage`,
    );
  }
}
