import { describe, expect, it } from 'vitest';
import { HANDSHAKE_FRESH_SEC, deriveVpnStatus } from '../../src/lib/travel/vpnstatus';

const NOW = 1_765_000_000;

describe('deriveVpnStatus', () => {
  it('off stays off', () => {
    const r = deriveVpnStatus({ mode: 'off', fwKillSwitchActive: false, nowSec: NOW });
    expect(r.level).toBe('off');
    expect(r.verified).toBe(false);
  });

  it('NEVER green from intent alone (no handshake)', () => {
    const r = deriveVpnStatus({ mode: 'protected', fwKillSwitchActive: true, nowSec: NOW });
    expect(r.verified).toBe(false);
    expect(r.level).toBe('connecting');
  });

  it('NEVER green when the kill-switch leg fails, even with a fresh handshake', () => {
    const r = deriveVpnStatus({
      mode: 'protected',
      fwKillSwitchActive: false,
      handshakeAgeSec: 5,
      nowSec: NOW,
    });
    expect(r.verified).toBe(false);
    expect(r.level).toBe('degraded');
    expect(r.reason).toMatch(/kill-switch/i);
  });

  it('green only when all three legs verify', () => {
    const r = deriveVpnStatus({
      mode: 'protected',
      fwKillSwitchActive: true,
      handshakeAgeSec: 30,
      nowSec: NOW,
    });
    expect(r.verified).toBe(true);
    expect(r.level).toBe('protected');
  });

  it('stale handshake degrades (fail closed, not green)', () => {
    const r = deriveVpnStatus({
      mode: 'protected',
      fwKillSwitchActive: true,
      handshakeAgeSec: HANDSHAKE_FRESH_SEC + 1,
      nowSec: NOW,
    });
    expect(r.verified).toBe(false);
    expect(r.level).toBe('degraded');
    expect(r.reason).toMatch(/stale/i);
  });

  it('hotel mode is amber with a countdown, never verified', () => {
    const r = deriveVpnStatus({
      mode: 'hotel_login',
      fwKillSwitchActive: false,
      handshakeAgeSec: 10,
      hotelUntil: NOW + 240,
      nowSec: NOW,
    });
    expect(r.level).toBe('hotel');
    expect(r.verified).toBe(false);
    expect(r.hotelRemainingSec).toBe(240);
  });

  it('connecting with all legs verified reports protected', () => {
    const r = deriveVpnStatus({
      mode: 'connecting',
      fwKillSwitchActive: true,
      handshakeAgeSec: 3,
      nowSec: NOW,
    });
    expect(r.verified).toBe(true);
    expect(r.level).toBe('protected');
  });

  it('failed mode surfaces as failed', () => {
    const r = deriveVpnStatus({ mode: 'failed', fwKillSwitchActive: true, nowSec: NOW });
    expect(r.level).toBe('failed');
  });
});
