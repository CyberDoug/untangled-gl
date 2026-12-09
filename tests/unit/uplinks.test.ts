import { describe, expect, it } from 'vitest';
import {
  UplinkInputSchema,
  computeWirelessOrder,
  encryptionFromScan,
  isDuplicateUplink,
  mapSavedUplinks,
  nextUplinkName,
  randomMac,
} from '../../src/lib/travel/uplinks';
import type { UciSectionMap } from '../../src/lib/travel/types';

const radios: UciSectionMap = {
  radio0: { '.name': 'radio0', '.type': 'wifi-device', '.index': 0, '.anonymous': false, band: '2g' },
  radio1: { '.name': 'radio1', '.type': 'wifi-device', '.index': 1, '.anonymous': false, band: '5g' },
};

const wifiIfaces: UciSectionMap = {
  default_radio0: {
    '.name': 'default_radio0', '.type': 'wifi-iface', '.index': 0, '.anonymous': false,
    device: 'radio0', mode: 'ap', network: 'lan', ssid: 'UnTangled',
  },
  trm_uplink1: {
    '.name': 'trm_uplink1', '.type': 'wifi-iface', '.index': 1, '.anonymous': false,
    device: 'radio1', mode: 'sta', network: 'trm_wwan',
    ssid: 'Hotel Lobby', bssid: '02:00:00:aa:bb:cc', encryption: 'psk2+ccmp',
    disabled: '1',
  },
  trm_uplink2: {
    '.name': 'trm_uplink2', '.type': 'wifi-iface', '.index': 2, '.anonymous': false,
    device: 'radio1', mode: 'sta', network: 'trm_wwan',
    ssid: 'HomeNet', encryption: 'sae', disabled: '1',
  },
};

const tmUplinks: UciSectionMap = {
  cfg02: {
    '.name': 'cfg02', '.type': 'uplink', '.index': 1, '.anonymous': true,
    device: 'radio1', ssid: 'Hotel Lobby', bssid: '02:00:00:AA:BB:CC',
    enabled: '1', con_end: '2026.12.07-15:40:11',
  },
  cfg03: {
    '.name': 'cfg03', '.type': 'uplink', '.index': 2, '.anonymous': true,
    device: 'radio1', ssid: 'HomeNet', enabled: '0',
  },
};

describe('mapSavedUplinks', () => {
  it('joins wireless STA ifaces with travelmate uplinks on (device,ssid,bssid)', () => {
    const list = mapSavedUplinks({ trmIface: 'trm_wwan', radios, wifiIfaces, tmUplinks });
    expect(list.map((u) => u.id)).toEqual(['trm_uplink1', 'trm_uplink2']);
    expect(list[0]).toMatchObject({
      ssid: 'Hotel Lobby',
      bssid: '02:00:00:AA:BB:CC',
      band: '5g',
      enabled: true,
      priority: 1,
      lastSeen: '2026.12.07-15:40:11',
    });
    expect(list[0].encryption.enabled).toBe(true);
    expect(list[1]).toMatchObject({ ssid: 'HomeNet', enabled: false, priority: 2 });
  });

  it('ignores AP-mode and non-trm_iface sections', () => {
    const list = mapSavedUplinks({ trmIface: 'trm_wwan', radios, wifiIfaces, tmUplinks });
    expect(list.find((u) => u.id === 'default_radio0')).toBeUndefined();
  });

  it('falls back to travelmate-only when wireless config is absent', () => {
    const list = mapSavedUplinks({
      trmIface: 'trm_wwan',
      radios: {},
      wifiIfaces: {},
      tmUplinks,
    });
    expect(list.map((u) => u.id)).toEqual(['cfg02', 'cfg03']);
    expect(list[0].band).toBe('unknown');
  });

  it('derives band from wifi-device even when wifi-iface has no band', () => {
    const list = mapSavedUplinks({ trmIface: 'trm_wwan', radios, wifiIfaces, tmUplinks });
    expect(list[0].band).toBe('5g');
  });
});

describe('nextUplinkName / isDuplicateUplink', () => {
  it('allocates the lowest free trm_uplinkN (ignoring non-uplink sections)', () => {
    expect(nextUplinkName(wifiIfaces)).toBe('trm_uplink3');
    expect(nextUplinkName({})).toBe('trm_uplink1');
    // gap-filling: if 1 is deleted, reuse it.
    const { trm_uplink1: _1, ...rest } = wifiIfaces;
    void _1;
    expect(nextUplinkName(rest)).toBe('trm_uplink1');
  });

  it('detects duplicates by (device,ssid) ignoring bssid when not provided', () => {
    expect(isDuplicateUplink(wifiIfaces, { device: 'radio1', ssid: 'HomeNet' })).toBe(true);
    expect(isDuplicateUplink(wifiIfaces, { device: 'radio0', ssid: 'HomeNet' })).toBe(false);
    expect(
      isDuplicateUplink(wifiIfaces, {
        device: 'radio1',
        ssid: 'Hotel Lobby',
        bssid: '02:00:00:aa:bb:cc',
      }),
    ).toBe(true);
    expect(
      isDuplicateUplink(wifiIfaces, {
        device: 'radio1',
        ssid: 'Hotel Lobby',
        bssid: '02:00:00:ff:ff:ff',
      }),
    ).toBe(false);
  });
});

describe('computeWirelessOrder', () => {
  it('reorders only STA ifaces, keeps devices and AP in place', () => {
    const order = computeWirelessOrder(radios, wifiIfaces, 'trm_wwan', [
      'trm_uplink2',
      'trm_uplink1',
    ]);
    // radios .index 0,1; default_radio0 .index 0 (type wifi-iface)
    // Expected absolute order by .index: radio0(0), default_radio0(0),
    // radio1(1), trm_uplink1(1→STA slot), trm_uplink2(2→STA slot)
    // STA slots filled with new order:
    expect(order).toEqual([
      'radio0',
      'default_radio0',
      'radio1',
      'trm_uplink2',
      'trm_uplink1',
    ]);
  });

  it('rejects a mismatched id list', () => {
    expect(() =>
      computeWirelessOrder(radios, wifiIfaces, 'trm_wwan', ['trm_uplink1']),
    ).toThrow(/does not match/);
    expect(() =>
      computeWirelessOrder(radios, wifiIfaces, 'trm_wwan', ['trm_uplink1', 'bogus']),
    ).toThrow(/does not match/);
  });
});

describe('randomMac', () => {
  it('is a locally-administered unicast MAC every time', () => {
    for (let i = 0; i < 50; i++) {
      const m = randomMac();
      expect(m).toMatch(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/);
      const b0 = parseInt(m.slice(0, 2), 16);
      expect(b0 & 0x02).toBe(0x02); // locally administered
      expect(b0 & 0x01).toBe(0x00); // unicast
    }
  });
});

describe('encryptionFromScan', () => {
  it.each([
    [{ enabled: false }, 'none'],
    [{ enabled: true, authentication: ['owe'] }, 'owe'],
    [{ enabled: true, wpa: [3], authentication: ['sae'] }, 'sae'],
    [{ enabled: true, wpa: [2, 3], authentication: ['sae'] }, 'sae-mixed'],
    [{ enabled: true, wpa: [2], authentication: ['psk'] }, 'psk2'],
    [{ enabled: true, wpa: [1, 2], authentication: ['psk'] }, 'psk-mixed'],
    [{ enabled: true, wpa: [2], authentication: ['8021x'] }, 'psk2'], // unsupported → safe default
  ] as const)('%j → %s', (enc, want) => {
    expect(encryptionFromScan(enc)).toBe(want);
  });
});

describe('UplinkInputSchema', () => {
  it('accepts a valid WPA2 PSK uplink', () => {
    const r = UplinkInputSchema.safeParse({
      ssid: 'Hotel',
      device: 'radio0',
      encryption: 'psk2',
      key: 'correcthorse',
    });
    expect(r.success).toBe(true);
  });

  it('requireKey:false skips only the key-required rule (edit flows)', () => {
    const r = UplinkInputSchema.safeParse(
      { ssid: 'Hotel', device: 'radio0', encryption: 'sae' },
      { requireKey: false },
    );
    expect(r.success).toBe(true);
    // Everything else still validates.
    const bad = UplinkInputSchema.safeParse(
      { ssid: '', device: 'radio0', encryption: 'sae' },
      { requireKey: false },
    );
    expect(bad.success).toBe(false);
  });

  it('rejects psk/sae without a key', () => {
    const r = UplinkInputSchema.safeParse({
      ssid: 'Hotel',
      device: 'radio0',
      encryption: 'sae',
    });
    expect(r.success).toBe(false);
    expect(r.success ? '' : r.error.issues[0].path[0]).toBe('key');
  });

  it('rejects a key on open/owe', () => {
    const r = UplinkInputSchema.safeParse({
      ssid: 'Hotel',
      device: 'radio0',
      encryption: 'owe',
      key: 'should-not-be-here',
    });
    expect(r.success).toBe(false);
  });

  it('rejects SSID > 32 bytes (UTF-8)', () => {
    const r = UplinkInputSchema.safeParse({
      ssid: '🛜'.repeat(9), // 36 bytes
      device: 'radio0',
      encryption: 'none',
    });
    expect(r.success).toBe(false);
  });

  it('rejects malformed BSSID', () => {
    const r = UplinkInputSchema.safeParse({
      ssid: 'X',
      device: 'radio0',
      encryption: 'none',
      bssid: 'not-a-mac',
    });
    expect(r.success).toBe(false);
  });

  it('accepts a valid macaddr and rejects a malformed one', () => {
    const okRes = UplinkInputSchema.safeParse({
      ssid: 'X', device: 'radio0', encryption: 'none', macaddr: '02:11:22:33:44:55',
    });
    expect(okRes.success).toBe(true);
    expect(okRes.success && okRes.data.macaddr).toBe('02:11:22:33:44:55');
    const bad = UplinkInputSchema.safeParse({
      ssid: 'X', device: 'radio0', encryption: 'none', macaddr: 'not-a-mac',
    });
    expect(bad.success).toBe(false);
  });

  it('rejects non-radioN device names', () => {
    const r = UplinkInputSchema.safeParse({
      ssid: 'X',
      device: '../../etc',
      encryption: 'none',
    });
    expect(r.success).toBe(false);
  });
});
