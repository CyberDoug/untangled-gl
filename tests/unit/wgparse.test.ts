import { describe, it, expect } from 'vitest';
import { parseWireGuardConfig, WG_MAX_BYTES } from '../../src/lib/travel/wgparse';

// Dummy, non-functional keys (base64 of ascii padding).
const PRIV = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';
const PUB = 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=';

const good = `
[Interface]
PrivateKey = ${PRIV}
Address = 10.7.0.3/32
DNS = 10.7.0.1

[Peer]
PublicKey = ${PUB}
Endpoint = vpn.example.test:51820
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
`;

describe('parseWireGuardConfig', () => {
  it('accepts a valid full-tunnel config', () => {
    const r = parseWireGuardConfig(good);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.config?.interface.address).toEqual(['10.7.0.3/32']);
    expect(r.config?.peers[0].allowedIps).toContain('0.0.0.0/0');
    expect(r.config?.peers[0].endpoint).toBe('vpn.example.test:51820');
  });

  it('REJECTS PostUp / PreDown script hooks', () => {
    const bad = good.replace('[Peer]', 'PostUp = iptables -F\n[Peer]');
    const r = parseWireGuardConfig(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/PostUp.*not permitted/i);
  });

  it('rejects SaveConfig and Table/FwMark overrides', () => {
    const bad = `[Interface]\nPrivateKey=${PRIV}\nAddress=10.0.0.2/32\nSaveConfig=true\nTable=off\n[Peer]\nPublicKey=${PUB}\nAllowedIPs=0.0.0.0/0`;
    const r = parseWireGuardConfig(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /SaveConfig/i.test(e))).toBe(true);
    expect(r.errors.some((e) => /Table/i.test(e))).toBe(true);
  });

  it('rejects unknown keys instead of silently dropping them', () => {
    const bad = good.replace('[Peer]', '[Peer]\nMysteryOption = foo');
    const r = parseWireGuardConfig(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/MysteryOption/);
  });

  it('rejects malformed PrivateKey', () => {
    const bad = good.replace(PRIV, 'not-a-key');
    const r = parseWireGuardConfig(bad);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/PrivateKey/i);
  });

  it('rejects malformed Endpoint', () => {
    const bad = good.replace('vpn.example.test:51820', 'no-port-here');
    const r = parseWireGuardConfig(bad);
    expect(r.ok).toBe(false);
  });

  it('rejects malformed AllowedIPs CIDR', () => {
    const bad = good.replace('0.0.0.0/0, ::/0', '999.0.0.0/33');
    const r = parseWireGuardConfig(bad);
    expect(r.ok).toBe(false);
  });

  it('warns on split-tunnel (no 0.0.0.0/0)', () => {
    const split = good.replace('0.0.0.0/0, ::/0', '10.0.0.0/8');
    const r = parseWireGuardConfig(split);
    expect(r.ok).toBe(true);
    expect(r.warnings.some((w) => w.includes('0.0.0.0/0'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('::/0'))).toBe(true);
  });

  it('rejects oversized input', () => {
    const r = parseWireGuardConfig('x'.repeat(WG_MAX_BYTES + 1));
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/exceeds/);
  });

  it('requires both [Interface] and [Peer]', () => {
    const r = parseWireGuardConfig('[Interface]\nPrivateKey=' + PRIV + '\nAddress=10.0.0.2/32');
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/\[Peer\]/);
  });

  it('rejects unsupported sections', () => {
    const r = parseWireGuardConfig(good + '\n[Weird]\nFoo=1');
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/unsupported section/i);
  });
});
