// Travel VPN ("Protect"): WireGuard profile import/list/delete plus the
// kill-switch state machine. Pure logic lives in ./travel/* (tested); this
// file is the I/O glue.
//
// SAFETY: every firewall-touching op list is screened by
// assertFirewallOpScope() before staging, and applied atomically with
// applyWithRollback() — a failed verify auto-reverts. Protect deletes the
// lan→wan forwarding, so LAN clients lose internet until the tunnel
// handshakes; that is the point (fail closed).

import { call } from './ubus';
import { applyWithRollback, type UciStageOp } from './travel/ucitxn';
import { parseWireGuardConfig, type WgParseResult } from './travel/wgparse';
import {
  TRAVEL_CONFIG,
  WG_PEER_TYPE,
  WgProfileNameSchema,
  mapWgProfiles,
  nextWgIfaceName,
  summarizeWgConfig,
  wgConfigToUci,
  wgDeleteOps,
  type WgSummary,
} from './travel/wgprofiles';
import {
  VPN_SECTION,
  assertFirewallOpScope,
  disconnectOps,
  hotelLoginEnterOps,
  hotelLoginExitOps,
  protectOps,
  readVpnIntent,
  type DhcpState,
  type FwState,
  type TravelVpnState,
} from './travel/vpnctl';
import { deriveVpnStatus, type VpnStatus } from './travel/vpnstatus';
import type { UciSectionMap, WgProfile } from './travel/types';

export type { WgParseResult, WgSummary, VpnStatus };
export { parseWireGuardConfig, summarizeWgConfig };

type UciValues = { values?: Record<string, Record<string, unknown>> };

async function getSections(
  config: string,
  type?: string,
  tolerateMissing = true,
): Promise<UciSectionMap> {
  try {
    const r = await call<UciValues>('uci', 'get', type ? { config, type } : { config });
    return (r?.values ?? {}) as UciSectionMap;
  } catch (e) {
    if (tolerateMissing) return {};
    throw e;
  }
}

export interface TravelVpnView {
  profiles: WgProfile[];
  status: VpnStatus;
  activeProfile?: WgProfile;
  intentMode: string;
  hotelUntil?: number;
  raw: {
    ifaces: UciSectionMap;
    peersByIface: Record<string, UciSectionMap>;
    fw: FwState;
    dhcp: DhcpState;
    tv: TravelVpnState;
  };
}

async function readFwState(): Promise<FwState> {
  // Fail CLOSED: if the firewall read errors, report forwardings as if
  // lan→wan existed so the kill-switch leg can never verify spuriously.
  try {
    const [zones, forwardings, rules] = await Promise.all([
      getSections('firewall', 'zone', false),
      getSections('firewall', 'forwarding', false),
      getSections('firewall', 'rule', false),
    ]);
    return { zones, forwardings, rules };
  } catch {
    return {
      zones: {},
      forwardings: {
        __unverified: {
          '.name': '__unverified',
          '.type': 'forwarding',
          '.index': 0,
          '.anonymous': true,
          src: 'lan',
          dest: 'wan',
        },
      },
      rules: {},
    };
  }
}

/** Seconds since the newest handshake on `iface`, from luci.wireguard. */
async function handshakeAge(iface: string | undefined, nowSec: number): Promise<number | undefined> {
  if (!iface) return undefined;
  try {
    const r = await call<Record<string, { peers?: Array<Record<string, unknown>> }>>(
      'luci.wireguard',
      'getWgInstances',
      {},
    );
    const inst = r?.[iface];
    if (!inst?.peers?.length) return undefined;
    let newest = 0;
    for (const p of inst.peers) {
      const t = Number(p['latest_handshake'] ?? 0);
      if (t > newest) newest = t;
    }
    if (!newest) return undefined;
    return Math.max(0, nowSec - newest);
  } catch {
    return undefined; // no grant / not installed → never claims freshness
  }
}

export async function loadTravelVpn(): Promise<TravelVpnView> {
  const nowSec = Math.floor(Date.now() / 1000);
  const ifaces = await getSections('network');
  const untangled = await getSections(TRAVEL_CONFIG);

  const profileMeta: UciSectionMap = {};
  for (const [n, s] of Object.entries(untangled)) if (s['.type'] === 'profile') profileMeta[n] = s;
  const vpnSection = untangled[VPN_SECTION];

  const peersByIface: Record<string, UciSectionMap> = {};
  for (const [n, s] of Object.entries(ifaces)) {
    const t = String(s['.type']);
    if (t.startsWith('wireguard_')) {
      const iface = t.slice('wireguard_'.length);
      (peersByIface[iface] ??= {})[n] = s;
    }
  }

  const profiles = mapWgProfiles(ifaces, profileMeta, peersByIface);
  const fw = await readFwState();
  const dhcpAll = await getSections('dhcp');
  const dnsmasq = Object.values(dhcpAll).find((s) => s['.type'] === 'dnsmasq');
  const tv: TravelVpnState = vpnSection ? { section: vpnSection } : {};

  const intent = readVpnIntent(tv, fw);
  const activeProfile = profiles.find((p) => p.interfaceName === intent.profile);
  const age = await handshakeAge(
    intent.mode === 'off' ? undefined : intent.profile,
    nowSec,
  );

  return {
    profiles,
    status: deriveVpnStatus({
      mode: intent.mode,
      fwKillSwitchActive: intent.fwKillSwitchActive,
      handshakeAgeSec: age,
      hotelUntil: intent.hotelUntil,
      nowSec,
    }),
    activeProfile,
    intentMode: intent.mode,
    hotelUntil: intent.hotelUntil,
    raw: { ifaces, peersByIface, fw, dhcp: { dnsmasq }, tv },
  };
}

/** Parse + validate a pasted .conf. Never logs the content. */
export function previewImport(text: string): WgParseResult {
  return parseWireGuardConfig(text);
}

export async function importProfile(label: string, text: string): Promise<string> {
  const nameCheck = WgProfileNameSchema.safeParse(label);
  if (!nameCheck.success) throw new Error(nameCheck.error.issues[0].message);
  const parsed = parseWireGuardConfig(text);
  if (!parsed.ok || !parsed.config) {
    throw new Error(parsed.errors[0] ?? 'Could not parse the configuration');
  }
  // /etc/config/untangled may not exist yet; `uci add` cannot create config
  // files, but a zero-byte append via the (path-scoped) file ACL can.
  await call('file', 'write', {
    path: `/etc/config/${TRAVEL_CONFIG}`,
    data: '',
    append: true,
  }).catch(() => {});
  const ifaces = await getSections('network');
  const name = nextWgIfaceName(ifaces);
  const ops = wgConfigToUci(name, nameCheck.data, parsed.config);
  await applyWithRollback(call, ops, { verify: verifyReachable });
  return name;
}

export async function deleteProfile(view: TravelVpnView, p: WgProfile): Promise<void> {
  if (view.intentMode !== 'off' && view.activeProfile?.id === p.id) {
    throw new Error('Disconnect the VPN before deleting its profile.');
  }
  const peers = view.raw.peersByIface[p.interfaceName] ?? {};
  const hasMeta = p.interfaceName in (await getSections(TRAVEL_CONFIG));
  const ops = wgDeleteOps(p.interfaceName, peers, hasMeta);
  await applyWithRollback(call, ops, { verify: verifyReachable });
}

const verifyReachable = async () => {
  await call('system', 'board', {});
};

/** After any firewall-affecting apply, make nftables reflect UCI (fw4 does
 *  not reliably rebuild on uci apply alone — same reason ubus.ts has
 *  firewallApply). Runs inside the rollback window, before confirm. */
const verifyFirewallReload = async () => {
  await call('file', 'exec', { command: '/etc/init.d/firewall', params: ['reload'] });
  await call('system', 'board', {});
};

/**
 * Engage Protect. This DELETES the lan→wan forwarding: LAN clients have no
 * internet until the tunnel works. Auto-reverts if the router becomes
 * unreachable during the rollback window.
 */
export async function protect(view: TravelVpnView, p: WgProfile): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const peers = view.raw.peersByIface[p.interfaceName] ?? {};
  const ops = protectOps(p, peers, view.raw.fw, view.raw.dhcp, view.raw.tv, nowSec);
  assertFirewallOpScope(ops, view.raw.fw);
  await applyWithRollback(call, ops, { verify: verifyFirewallReload });
}

export async function disconnect(view: TravelVpnView): Promise<void> {
  const iface = view.activeProfile?.interfaceName;
  const peers = iface ? (view.raw.peersByIface[iface] ?? {}) : {};
  const ops = disconnectOps(iface, peers, view.raw.fw, view.raw.dhcp, view.raw.tv);
  assertFirewallOpScope(ops, view.raw.fw);
  await applyWithRollback(call, ops, { verify: verifyFirewallReload });
}

export async function hotelLoginEnter(view: TravelVpnView, windowSec: number): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const ops = hotelLoginEnterOps(view.raw.fw, view.raw.tv, nowSec, windowSec);
  assertFirewallOpScope(ops, view.raw.fw);
  await applyWithRollback(call, ops, { verify: verifyFirewallReload });
}

export async function hotelLoginExit(view: TravelVpnView): Promise<void> {
  const ops = hotelLoginExitOps(view.raw.fw, view.raw.tv);
  assertFirewallOpScope(ops, view.raw.fw);
  await applyWithRollback(call, ops, { verify: verifyFirewallReload });
}
