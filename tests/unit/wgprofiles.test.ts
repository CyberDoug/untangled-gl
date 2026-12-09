import { describe, expect, it } from 'vitest';
import {
  TRAVEL_CONFIG,
  WG_IFACE_PREFIX,
  WgProfileNameSchema,
  mapWgProfiles,
  nextWgIfaceName,
  summarizeWgConfig,
  wgConfigToUci,
  wgDeleteOps,
} from '../../src/lib/travel/wgprofiles';
import { parseWireGuardConfig } from '../../src/lib/travel/wgparse';
import type { UciSectionMap } from '../../src/lib/travel/types';

// Dummy, non-functional keys (base64 of ascii padding).
const PRIV = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';
const PUB = 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=';

const good = `
[Interface]
PrivateKey = ${PRIV}
Address = 10.7.0.3/32, fd00:7::3/128
DNS = 10.7.0.1
MTU = 1380

[Peer]
PublicKey = ${PUB}
Endpoint = vpn.example.test:51820
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
`;

const sec = (over: Record<string, unknown>) => ({
  '.name': over['.name'] as string,
  '.type': over['.type'] as string,
  '.index': (over['.index'] as number) ?? 0,
  '.anonymous': (over['.anonymous'] as boolean) ?? false,
  ...over,
});

describe('wgprofiles: naming', () => {
  it('nextWgIfaceName gap-fills from 0', () => {
    const ifaces: UciSectionMap = {
      lan: sec({ '.name': 'lan', '.type': 'interface', proto: 'static' }),
      twg0: sec({ '.name': 'twg0', '.type': 'interface', proto: 'wireguard' }),
      twg2: sec({ '.name': 'twg2', '.type': 'interface', proto: 'wireguard' }),
    };
    expect(nextWgIfaceName(ifaces)).toBe('twg1');
  });

  it('WgProfileNameSchema trims and bounds', () => {
    expect(WgProfileNameSchema.safeParse('  Home  ').success).toBe(true);
    expect(WgProfileNameSchema.safeParse('').success).toBe(false);
    expect(WgProfileNameSchema.safeParse('x'.repeat(49)).success).toBe(false);
    expect(WgProfileNameSchema.safeParse('line\nbreak').success).toBe(false);
  });
});

describe('wgprofiles: wgConfigToUci', () => {
  const parsed = parseWireGuardConfig(good);
  it('fixture parses', () => expect(parsed.ok).toBe(true));
  const cfg = parsed.config!;

  it('rejects non-twg interface names', () => {
    expect(() => wgConfigToUci('wg0', 'x', cfg)).toThrow(/travel-managed/);
  });

  it('creates a disabled wireguard interface + peer + travel metadata', () => {
    const ops = wgConfigToUci('twg0', 'Home', cfg);
    expect(ops).toHaveLength(3);

    const [iface, peer, meta] = ops;
    expect(iface).toMatchObject({
      op: 'add',
      config: 'network',
      type: 'interface',
      name: 'twg0',
    });
    expect(iface.op === 'add' && iface.values).toMatchObject({
      proto: 'wireguard',
      disabled: '1',
      private_key: PRIV,
      addresses: ['10.7.0.3/32', 'fd00:7::3/128'],
      mtu: '1380',
    });
    expect(iface.op === 'add' && iface.values).not.toHaveProperty('listen_port');

    expect(peer).toMatchObject({ op: 'add', config: 'network', type: 'wireguard_twg0' });
    expect(peer.op === 'add' && peer.values).toMatchObject({
      public_key: PUB,
      endpoint_host: 'vpn.example.test',
      endpoint_port: '51820',
      allowed_ips: ['0.0.0.0/0', '::/0'],
      persistent_keepalive: '25',
      // Protect owns route installation; netifd must NOT auto-route.
      route_allowed_ips: '0',
    });
    expect(peer.op === 'add' && peer.values).not.toHaveProperty('preshared_key');

    expect(meta).toMatchObject({
      op: 'add',
      config: TRAVEL_CONFIG,
      type: 'profile',
      name: 'twg0',
    });
    expect(meta.op === 'add' && meta.values).toMatchObject({
      name: 'Home',
      iface: 'twg0',
      dns: ['10.7.0.1'],
    });
  });

  it('splits bracketed IPv6 endpoint into host/port', () => {
    const r = parseWireGuardConfig(
      good.replace('vpn.example.test:51820', '[2001:db8::1]:51820'),
    );
    expect(r.ok).toBe(true);
    const ops = wgConfigToUci('twg0', 'v6', r.config!);
    const peer = ops[1];
    expect(peer.op === 'add' && peer.values).toMatchObject({
      endpoint_host: '2001:db8::1',
      endpoint_port: '51820',
    });
  });

  it('summarizeWgConfig flags full-tunnel', () => {
    const s = summarizeWgConfig(cfg);
    expect(s.fullTunnelV4).toBe(true);
    expect(s.fullTunnelV6).toBe(true);
    expect(s.endpoint).toBe('vpn.example.test:51820');
  });
});

describe('wgprofiles: mapWgProfiles', () => {
  const ifaces: UciSectionMap = {
    lan: sec({ '.name': 'lan', '.type': 'interface', '.index': 1, proto: 'static' }),
    // user's own wg0 — must be IGNORED (not twg-prefixed)
    wg0: sec({
      '.name': 'wg0',
      '.type': 'interface',
      '.index': 5,
      proto: 'wireguard',
      private_key: PRIV,
      addresses: ['10.9.0.9/32'],
    }),
    twg0: sec({
      '.name': 'twg0',
      '.type': 'interface',
      '.index': 6,
      proto: 'wireguard',
      disabled: '1',
      private_key: PRIV,
      addresses: ['10.7.0.3/32'],
    }),
  };
  const profiles: UciSectionMap = {
    twg0: sec({
      '.name': 'twg0',
      '.type': 'profile',
      name: 'Home',
      dns: ['10.7.0.1'],
    }),
  };
  const peersByIface = {
    twg0: {
      cfg0a: sec({
        '.name': 'cfg0a',
        '.type': 'wireguard_twg0',
        '.anonymous': true,
        public_key: PUB,
        endpoint_host: 'vpn.example.test',
        endpoint_port: '51820',
        allowed_ips: ['0.0.0.0/0', '::/0'],
      }),
    } as UciSectionMap,
  };

  it('surfaces only travel-managed interfaces, never the private key', () => {
    const list = mapWgProfiles(ifaces, profiles, peersByIface);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: 'twg0',
      name: 'Home',
      interfaceName: 'twg0',
      address: ['10.7.0.3/32'],
      dns: ['10.7.0.1'],
      endpoint: 'vpn.example.test:51820',
      allowedIps: ['0.0.0.0/0', '::/0'],
      hasPrivateKey: true,
    });
    expect(JSON.stringify(list)).not.toContain(PRIV);
  });

  it('falls back to iface name when travel metadata is missing', () => {
    const list = mapWgProfiles(ifaces, {}, peersByIface);
    expect(list[0].name).toBe('twg0');
    expect(list[0].dns).toEqual([]);
  });
});

describe('wgprofiles: wgDeleteOps', () => {
  it('deletes iface + every peer + metadata', () => {
    const peers: UciSectionMap = {
      cfg0a: sec({ '.name': 'cfg0a', '.type': 'wireguard_twg0', '.anonymous': true }),
      cfg0b: sec({ '.name': 'cfg0b', '.type': 'wireguard_twg0', '.anonymous': true }),
    };
    const ops = wgDeleteOps('twg0', peers, true);
    expect(ops).toEqual([
      { op: 'delete', config: 'network', section: 'twg0' },
      { op: 'delete', config: 'network', section: 'cfg0a' },
      { op: 'delete', config: 'network', section: 'cfg0b' },
      { op: 'delete', config: TRAVEL_CONFIG, section: 'twg0' },
    ]);
  });

  it('skips metadata delete when absent', () => {
    const ops = wgDeleteOps('twg0', {}, false);
    expect(ops.map((o) => o.config)).toEqual(['network']);
  });
});

describe(`wgprofiles: ${WG_IFACE_PREFIX} prefix`, () => {
  it('is short enough for IFNAMSIZ with 3-digit index', () => {
    expect(`${WG_IFACE_PREFIX}999`.length).toBeLessThanOrEqual(15);
  });
});
