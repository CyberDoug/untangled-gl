import { describe, expect, it } from 'vitest';
import { MODEM_PKGS, TETHER_PKGS, derivePreflight } from '../../src/lib/travel/preflight';

const idx = (names: string[]) => ({ mgr: 'apk' as const, names: new Set(names) });

describe('derivePreflight', () => {
  it('unknown when the package list is unreadable — never claims ready', () => {
    const p = derivePreflight(null);
    expect(p.known).toBe(false);
    expect(p.android.ready).toBe(false);
    expect(p.modem.ready).toBe(false);
  });

  it('all bundles ready when everything is installed', () => {
    const p = derivePreflight(idx([...TETHER_PKGS, ...MODEM_PKGS]));
    expect(p.known).toBe(true);
    expect(p.android.ready).toBe(true);
    expect(p.iphone.ready).toBe(true);
    expect(p.modem.ready).toBe(true);
    expect(p.tetherMissing).toEqual([]);
  });

  it('android needs rndis AND ncm; iphone needs all three of its packages', () => {
    const p = derivePreflight(idx(['kmod-usb-net-rndis', 'kmod-usb-net-ipheth', 'usbmuxd']));
    expect(p.android.ready).toBe(false);
    expect(p.android.missing).toEqual(['kmod-usb-net-cdc-ncm']);
    expect(p.iphone.ready).toBe(false);
    expect(p.iphone.missing).toEqual(['libimobiledevice-utils']);
  });

  it('either modem stack (QMI or MBIM) counts as ready', () => {
    expect(derivePreflight(idx(['uqmi', 'kmod-usb-net-qmi-wwan'])).modem.ready).toBe(true);
    expect(derivePreflight(idx(['umbim', 'kmod-usb-net-cdc-mbim'])).modem.ready).toBe(true);
    expect(derivePreflight(idx(['uqmi', 'umbim'])).modem.ready).toBe(false);
  });

  it('reports the package manager for the install path', () => {
    expect(derivePreflight({ mgr: 'opkg', names: new Set() }).mgr).toBe('opkg');
  });
});
