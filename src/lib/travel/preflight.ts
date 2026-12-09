// Driver-preflight derivation (pure). Tethering/modem kmods must be
// installed while the router still has internet; these bundles say what is
// missing per device class. The install command lines built from these
// arrays are mirrored verbatim in the rpcd ACL (exec grants are exact-match)
// — change one, change both.

export const TETHER_PKGS = [
  'kmod-usb-net-rndis', // Android (older)
  'kmod-usb-net-cdc-ncm', // Android 14+
  'kmod-usb-net-ipheth', // iPhone
  'usbmuxd', // iPhone pairing
  'libimobiledevice-utils', // iPhone trust prompt
] as const;

export const MODEM_PKGS = [
  'uqmi',
  'kmod-usb-net-qmi-wwan',
  'umbim',
  'kmod-usb-net-cdc-mbim',
] as const;

export interface PreflightBundle {
  ready: boolean;
  missing: string[];
}

export interface Preflight {
  /** False when the package list could not be read (no verdict, not "ready"). */
  known: boolean;
  mgr: 'apk' | 'opkg' | null;
  android: PreflightBundle;
  iphone: PreflightBundle;
  modem: PreflightBundle;
  tetherMissing: string[];
  modemMissing: string[];
}

export function derivePreflight(
  idx: { mgr: 'apk' | 'opkg'; names: Set<string> } | null,
): Preflight {
  if (!idx) {
    const unknown = { ready: false, missing: [] as string[] };
    return {
      known: false,
      mgr: null,
      android: unknown,
      iphone: unknown,
      modem: unknown,
      tetherMissing: [],
      modemMissing: [],
    };
  }
  const miss = (pkgs: readonly string[]) => pkgs.filter((p) => !idx.names.has(p));
  const bundle = (pkgs: readonly string[]): PreflightBundle => {
    const missing = miss(pkgs);
    return { ready: missing.length === 0, missing };
  };
  const android = bundle(['kmod-usb-net-rndis', 'kmod-usb-net-cdc-ncm']);
  const iphone = bundle(['kmod-usb-net-ipheth', 'usbmuxd', 'libimobiledevice-utils']);
  // Either modem stack (QMI or MBIM) counts as ready.
  const qmi = bundle(['uqmi', 'kmod-usb-net-qmi-wwan']);
  const mbim = bundle(['umbim', 'kmod-usb-net-cdc-mbim']);
  const modem: PreflightBundle = {
    ready: qmi.ready || mbim.ready,
    missing: qmi.ready || mbim.ready ? [] : miss(MODEM_PKGS),
  };
  return {
    known: true,
    mgr: idx.mgr,
    android,
    iphone,
    modem,
    tetherMissing: miss(TETHER_PKGS),
    modemMissing: miss(MODEM_PKGS),
  };
}
