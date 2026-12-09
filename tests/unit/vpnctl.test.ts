import { describe, expect, it } from 'vitest';
import type { UciSectionMap, WgProfile } from '../../src/lib/travel/types';
import type { UciStageOp } from '../../src/lib/travel/ucitxn';
import { TRAVEL_CONFIG } from '../../src/lib/travel/wgprofiles';
import {
  FW_BLOCK6,
  FW_HOTEL_FWD,
  FW_WG_FWD,
  FW_WG_ZONE,
  HOTEL_LOGIN_MAX_SEC,
  VPN_SECTION,
  assertFirewallOpScope,
  disconnectOps,
  hasLanWanForward,
  hotelLoginEnterOps,
  hotelLoginExitOps,
  profileRoutesV6,
  protectOps,
  readVpnIntent,
} from '../../src/lib/travel/vpnctl';

const sect = (
  name: string,
  type: string,
  v: Record<string, unknown> = {},
  anon = false,
): UciSectionMap[string] => ({
  '.name': name,
  '.type': type,
  '.index': 0,
  '.anonymous': anon,
  ...v,
});

/** Stock Slate AX firewall as reconned (RoamWrt, 2026-12-08). */
function stockFw() {
  return {
    zones: {
      cfg02dc81: sect('cfg02dc81', 'zone', { name: 'lan', network: ['lan'] }, true),
      cfg03dc81: sect(
        'cfg03dc81',
        'zone',
        { name: 'wan', network: ['wan', 'wan6', 'wwan', 'trm_wwan', 'trm_wwan6'], input: 'REJECT' },
        true,
      ),
    } as UciSectionMap,
    forwardings: {
      cfg04ad58: sect('cfg04ad58', 'forwarding', { src: 'lan', dest: 'wan' }, true),
    } as UciSectionMap,
    rules: {} as UciSectionMap,
  };
}

function stockDhcp() {
  return {
    dnsmasq: sect('cfg01411c', 'dnsmasq', { domainneeded: '1', localise_queries: '1' }, true),
  };
}

const profile: WgProfile = {
  id: 'twg0',
  name: 'Mullvad NL',
  interfaceName: 'twg0',
  address: ['10.7.0.3/32'],
  dns: ['10.7.0.1'],
  endpoint: '203.0.113.44:51820',
  allowedIps: ['0.0.0.0/0'],
  hasPrivateKey: true,
};

const peers: UciSectionMap = {
  cfg10wg: sect('cfg10wg', 'wireguard_twg0', {
    public_key: 'x',
    allowed_ips: ['0.0.0.0/0'],
    route_allowed_ips: '0',
  }),
};

const NOW = 1_765_000_000;

type AddOp = Extract<UciStageOp, { op: 'add' }>;
type SetOp = Extract<UciStageOp, { op: 'set' }>;
type DelOp = Extract<UciStageOp, { op: 'delete' }>;

function findAdd(ops: UciStageOp[], config: string, name?: string): AddOp {
  const o = ops.find(
    (x): x is AddOp => x.op === 'add' && x.config === config && (name === undefined || x.name === name),
  );
  if (!o) throw new Error(`no add ${config}.${name}`);
  return o;
}
function findSet(ops: UciStageOp[], config: string, section: string): SetOp {
  const o = ops.find(
    (x): x is SetOp => x.op === 'set' && x.config === config && x.section === section,
  );
  if (!o) throw new Error(`no set ${config}.${section}`);
  return o;
}
function findDel(ops: UciStageOp[], config: string, section?: string): DelOp {
  const o = ops.find(
    (x): x is DelOp =>
      x.op === 'delete' && x.config === config && (section === undefined || x.section === section),
  );
  if (!o) throw new Error(`no delete ${config}.${section}`);
  return o;
}
function fwOp(ops: UciStageOp[], name: string): UciStageOp | undefined {
  return ops.find(
    (o) =>
      o.config === 'firewall' &&
      ((o.op === 'add' && o.name === name) || ((o.op === 'set' || o.op === 'delete') && o.section === name)),
  );
}

describe('hasLanWanForward', () => {
  it('finds the stock anon section', () => {
    expect(hasLanWanForward(stockFw().forwardings)).toBe(true);
  });
  it('false when none', () => {
    expect(hasLanWanForward({})).toBe(false);
  });
  it('ignores wan→lan or lan→ut_wg', () => {
    const f: UciSectionMap = {
      a: sect('a', 'forwarding', { src: 'wan', dest: 'lan' }),
      b: sect('b', 'forwarding', { src: 'lan', dest: 'ut_wg' }),
    };
    expect(hasLanWanForward(f)).toBe(false);
  });
});

describe('protectOps — stock → protected', () => {
  const ops = protectOps(profile, peers, stockFw(), stockDhcp(), {}, NOW);

  it('adds ut_wg zone with the active iface', () => {
    const z = findAdd(ops, 'firewall', FW_WG_ZONE);
    expect(z.values?.network).toEqual(['twg0']);
    expect(z.values?.masq).toBe('1');
  });

  it('adds lan→ut_wg forwarding', () => {
    expect(findAdd(ops, 'firewall', FW_WG_FWD).values).toEqual({ src: 'lan', dest: FW_WG_ZONE });
  });

  it('deletes the stock lan→wan forwarding by its real section id', () => {
    const d = ops.filter((o): o is DelOp => o.op === 'delete' && o.config === 'firewall');
    expect(d).toEqual([{ op: 'delete', config: 'firewall', section: 'cfg04ad58' }]);
  });

  it('adds v6 block when profile has no ::/0', () => {
    const r = findAdd(ops, 'firewall', FW_BLOCK6);
    expect(r.values?.family).toBe('ipv6');
    expect(r.values?.target).toBe('REJECT');
  });

  it('pins dnsmasq to the WG DNS and sets noresolv', () => {
    expect(findSet(ops, 'dhcp', 'cfg01411c').values).toEqual({ noresolv: '1', server: ['10.7.0.1'] });
  });

  it('records intent + DNS snapshot in untangled.vpn', () => {
    const r = findAdd(ops, TRAVEL_CONFIG, VPN_SECTION);
    expect(r.values).toMatchObject({
      mode: 'protected',
      profile: 'twg0',
      had_lan_wan_fwd: '1',
      saved_dns_noresolv: '0',
      saved_dns_server: [],
    });
  });

  it('enables the interface', () => {
    expect(findSet(ops, 'network', 'twg0').values.disabled).toBe('0');
  });

  it('flips every peer route_allowed_ips → 1 in the SAME op list as the lan→wan delete', () => {
    expect(findSet(ops, 'network', 'cfg10wg').values.route_allowed_ips).toBe('1');
    // And the delete is in the same list → one txn.
    expect(ops.some((o) => o.op === 'delete' && o.section === 'cfg04ad58')).toBe(true);
  });

  it('passes the firewall op-scope guard', () => {
    expect(() => assertFirewallOpScope(ops, stockFw())).not.toThrow();
  });
});

describe('protectOps — idempotent', () => {
  it('second call on an already-protected target yields set-not-add and no duplicate delete', () => {
    const fw = stockFw();
    // Simulate: zone/fwd/rule already exist (named), lan→wan already gone.
    fw.zones[FW_WG_ZONE] = sect(FW_WG_ZONE, 'zone', { name: FW_WG_ZONE, network: ['twg0'] });
    fw.forwardings = {
      [FW_WG_FWD]: sect(FW_WG_FWD, 'forwarding', { src: 'lan', dest: FW_WG_ZONE }),
    };
    fw.rules[FW_BLOCK6] = sect(FW_BLOCK6, 'rule', {});
    const tv = {
      section: sect(VPN_SECTION, 'vpn', {
        mode: 'protected',
        profile: 'twg0',
        had_lan_wan_fwd: '1',
        saved_dns_noresolv: '0',
        saved_dns_server: [],
      }),
    };
    const ops = protectOps(profile, peers, fw, stockDhcp(), tv, NOW);
    // No firewall deletes (nothing to delete).
    expect(ops.filter((o) => o.op === 'delete' && o.config === 'firewall')).toHaveLength(0);
    // Zone/fwd/rule become `set` not `add`.
    expect(fwOp(ops, FW_WG_ZONE)?.op).toBe('set');
    // untangled.vpn is `set`, and does NOT re-snapshot DNS.
    const r = findSet(ops, TRAVEL_CONFIG, VPN_SECTION);
    expect('saved_dns_noresolv' in r.values).toBe(false);
    // had_lan_wan_fwd preserved from previous.
    expect(r.values.had_lan_wan_fwd).toBe('1');
    expect(() => assertFirewallOpScope(ops, fw)).not.toThrow();
  });

  it('switching profile updates zone network list', () => {
    const fw = stockFw();
    fw.zones[FW_WG_ZONE] = sect(FW_WG_ZONE, 'zone', { name: FW_WG_ZONE, network: ['twg0'] });
    const p2: WgProfile = { ...profile, id: 'twg1', interfaceName: 'twg1' };
    const peers2: UciSectionMap = { x: sect('x', 'wireguard_twg1', {}) };
    const ops = protectOps(p2, peers2, fw, stockDhcp(), {}, NOW);
    expect(findSet(ops, 'firewall', FW_WG_ZONE).values.network).toEqual(['twg1']);
  });
});

describe('protectOps — v6 handling', () => {
  it('omits v6-block when profile has ::/0', () => {
    const p = { ...profile, allowedIps: ['0.0.0.0/0', '::/0'] };
    const ops = protectOps(p, peers, stockFw(), stockDhcp(), {}, NOW);
    expect(fwOp(ops, FW_BLOCK6)).toBeUndefined();
  });
  it('deletes a stale v6-block when switching to a dual-stack profile', () => {
    const p = { ...profile, allowedIps: ['0.0.0.0/0', '::/0'] };
    const fw = stockFw();
    fw.rules[FW_BLOCK6] = sect(FW_BLOCK6, 'rule', {});
    const ops = protectOps(p, peers, fw, stockDhcp(), {}, NOW);
    expect(ops).toContainEqual({ op: 'delete', config: 'firewall', section: FW_BLOCK6 });
  });
});

describe('protectOps — refuses non-twg', () => {
  it('throws on wg0', () => {
    const p = { ...profile, id: 'wg0', interfaceName: 'wg0' };
    expect(() => protectOps(p, {}, stockFw(), stockDhcp(), {}, NOW)).toThrow(/non-travel/);
  });
});

describe('protectOps — no DNS in profile', () => {
  it('does not touch dhcp when the profile has no DNS entries', () => {
    const p = { ...profile, dns: [] };
    const ops = protectOps(p, peers, stockFw(), stockDhcp(), {}, NOW);
    expect(ops.some((o) => o.config === 'dhcp')).toBe(false);
    // Still snapshots (so disconnect is a no-op restore).
    expect(findAdd(ops, TRAVEL_CONFIG, VPN_SECTION).values?.saved_dns_noresolv).toBe('0');
  });
});

describe('disconnectOps', () => {
  function protectedState() {
    const fw = {
      zones: {
        ...stockFw().zones,
        [FW_WG_ZONE]: sect(FW_WG_ZONE, 'zone', { name: FW_WG_ZONE, network: ['twg0'] }),
      } as UciSectionMap,
      forwardings: {
        [FW_WG_FWD]: sect(FW_WG_FWD, 'forwarding', { src: 'lan', dest: FW_WG_ZONE }),
      } as UciSectionMap,
      rules: { [FW_BLOCK6]: sect(FW_BLOCK6, 'rule', {}) } as UciSectionMap,
    };
    const tv = {
      section: sect(VPN_SECTION, 'vpn', {
        mode: 'protected',
        profile: 'twg0',
        had_lan_wan_fwd: '1',
        saved_dns_noresolv: '0',
        saved_dns_server: [],
      }),
    };
    return { fw, tv };
  }

  it('re-adds anon lan→wan when it was there before and is gone now', () => {
    const { fw, tv } = protectedState();
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    const add = findAdd(ops, 'firewall');
    expect(add.type).toBe('forwarding');
    expect(add.values).toEqual({ src: 'lan', dest: 'wan' });
    expect(add.name).toBeUndefined(); // anon — matches stock
  });

  it('does NOT re-add lan→wan if one somehow already exists', () => {
    const { fw, tv } = protectedState();
    fw.forwardings['x'] = sect('x', 'forwarding', { src: 'lan', dest: 'wan' });
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    expect(ops.some((o) => o.op === 'add' && o.config === 'firewall')).toBe(false);
  });

  it('does NOT re-add lan→wan if we never recorded one', () => {
    const { fw, tv } = protectedState();
    tv.section['had_lan_wan_fwd'] = '0';
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    expect(ops.some((o) => o.op === 'add' && o.config === 'firewall')).toBe(false);
  });

  it('deletes ut_wg zone/fwd/rule', () => {
    const { fw, tv } = protectedState();
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    const del = ops
      .filter((o): o is DelOp => o.op === 'delete' && o.config === 'firewall')
      .map((o) => o.section);
    expect(del).toEqual(expect.arrayContaining([FW_WG_FWD, FW_WG_ZONE, FW_BLOCK6]));
  });

  it('restores dnsmasq by DELETING noresolv/server when snapshot had neither', () => {
    const { fw, tv } = protectedState();
    const dhcp = {
      dnsmasq: sect('cfg01411c', 'dnsmasq', { noresolv: '1', server: ['10.7.0.1'] }, true),
    };
    const ops = disconnectOps('twg0', peers, fw, dhcp, tv);
    expect(findDel(ops, 'dhcp').options).toEqual(['noresolv', 'server']);
    // No `set` with empty values.
    expect(ops.some((o) => o.op === 'set' && o.config === 'dhcp')).toBe(false);
  });

  it('restores dnsmasq by SET when snapshot had explicit values', () => {
    const { fw, tv } = protectedState();
    tv.section['saved_dns_noresolv'] = '1';
    tv.section['saved_dns_server'] = ['1.1.1.1'];
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    expect(findSet(ops, 'dhcp', 'cfg01411c').values).toEqual({ noresolv: '1', server: ['1.1.1.1'] });
  });

  it('disables the interface and resets peers to route_allowed_ips=0', () => {
    const { fw, tv } = protectedState();
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    expect(ops).toContainEqual({
      op: 'set',
      config: 'network',
      section: 'twg0',
      values: { disabled: '1' },
    });
    expect(ops).toContainEqual({
      op: 'set',
      config: 'network',
      section: 'cfg10wg',
      values: { route_allowed_ips: '0' },
    });
  });

  it('clears untangled.vpn snapshot + mode', () => {
    const { fw, tv } = protectedState();
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    expect(findSet(ops, TRAVEL_CONFIG, VPN_SECTION).values.mode).toBe('off');
    expect(findDel(ops, TRAVEL_CONFIG, VPN_SECTION).options).toEqual([
      'saved_dns_noresolv',
      'saved_dns_server',
    ]);
  });

  it('passes the firewall op-scope guard', () => {
    const { fw, tv } = protectedState();
    const ops = disconnectOps('twg0', peers, fw, stockDhcp(), tv);
    expect(() => assertFirewallOpScope(ops, fw)).not.toThrow();
  });
});

describe('hotelLogin', () => {
  const tv = {
    section: sect(VPN_SECTION, 'vpn', { mode: 'protected', profile: 'twg0' }),
  };

  it('enter: adds named lan→wan + records expiry (clamped)', () => {
    const ops = hotelLoginEnterOps(stockFw(), tv, NOW, 99999);
    expect(findAdd(ops, 'firewall', FW_HOTEL_FWD).values).toEqual({ src: 'lan', dest: 'wan' });
    const r = findSet(ops, TRAVEL_CONFIG, VPN_SECTION);
    expect(Number(r.values.hotel_until)).toBe(NOW + HOTEL_LOGIN_MAX_SEC);
    expect(r.values.mode).toBe('hotel_login');
  });

  it('enter: idempotent (set when already present)', () => {
    const fw = stockFw();
    fw.forwardings[FW_HOTEL_FWD] = sect(FW_HOTEL_FWD, 'forwarding', { src: 'lan', dest: 'wan' });
    const ops = hotelLoginEnterOps(fw, tv, NOW, 600);
    expect(fwOp(ops, FW_HOTEL_FWD)?.op).toBe('set');
  });

  it('exit: deletes named forward and returns to protected', () => {
    const fw = stockFw();
    fw.forwardings[FW_HOTEL_FWD] = sect(FW_HOTEL_FWD, 'forwarding', { src: 'lan', dest: 'wan' });
    const ops = hotelLoginExitOps(fw, tv);
    expect(ops).toContainEqual({ op: 'delete', config: 'firewall', section: FW_HOTEL_FWD });
    const r = findSet(ops, TRAVEL_CONFIG, VPN_SECTION);
    expect(r.values.mode).toBe('protected');
    expect(r.values.hotel_until).toBe('');
  });
});

describe('readVpnIntent', () => {
  it('off when section absent', () => {
    expect(readVpnIntent({}, stockFw())).toMatchObject({ mode: 'off', fwKillSwitchActive: false });
  });
  it('protected + killSwitchActive when no lan→wan forward', () => {
    const r = readVpnIntent(
      { section: sect('vpn', 'vpn', { mode: 'protected', profile: 'twg0' }) },
      { zones: {}, forwardings: {}, rules: {} },
    );
    expect(r).toMatchObject({ mode: 'protected', profile: 'twg0', fwKillSwitchActive: true });
  });
  it('hotel_login forces fwKillSwitchActive=false regardless', () => {
    const r = readVpnIntent(
      { section: sect('vpn', 'vpn', { mode: 'hotel_login', hotel_until: String(NOW + 60) }) },
      { zones: {}, forwardings: {}, rules: {} },
    );
    expect(r.fwKillSwitchActive).toBe(false);
    expect(r.hotelUntil).toBe(NOW + 60);
  });
  it('unknown mode → off', () => {
    expect(readVpnIntent({ section: sect('vpn', 'vpn', { mode: 'weird' }) }, stockFw()).mode).toBe(
      'off',
    );
  });
});

describe('assertFirewallOpScope', () => {
  it('rejects a delete on an unrelated zone', () => {
    expect(() =>
      assertFirewallOpScope(
        [{ op: 'delete', config: 'firewall', section: 'cfg02dc81' }],
        stockFw(),
      ),
    ).toThrow(/escapes/);
  });
  it('allows deleting the exact lan→wan section it was given', () => {
    expect(() =>
      assertFirewallOpScope(
        [{ op: 'delete', config: 'firewall', section: 'cfg04ad58' }],
        stockFw(),
      ),
    ).not.toThrow();
  });
});

describe('profileRoutesV6', () => {
  it('detects ::/0 variants', () => {
    expect(profileRoutesV6({ ...profile, allowedIps: ['::/0'] })).toBe(true);
    expect(profileRoutesV6({ ...profile, allowedIps: ['::0/0'] })).toBe(true);
    expect(profileRoutesV6({ ...profile, allowedIps: ['0.0.0.0/0'] })).toBe(false);
  });
});
