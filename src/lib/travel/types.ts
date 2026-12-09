// Shared domain types for the travel layer.
//
// Ported from RoamWrt (the predecessor project this fork absorbed; see
// FORK-PLAN.md). Everything in src/lib/travel/ is framework-free TypeScript:
// no Svelte imports, no I/O except through the injected ubus call.

export type WifiBand = '2g' | '5g' | '6g' | 'unknown';

export interface WifiEncryption {
  enabled: boolean;
  description: string;
  wpa: number[];
  authentication: string[];
  ciphers: string[];
}

/** One saved Travelmate uplink (joined wireless + travelmate sections). */
export interface SavedUplink {
  id: string;
  ssid: string;
  bssid?: string;
  device: string;
  band: WifiBand;
  encryption: WifiEncryption;
  enabled: boolean;
  /** 1-based; Travelmate tries uplinks in wifi-iface file order. */
  priority: number;
  lastSeen?: string;
}

/** One imported WireGuard profile (travel-managed `twgN` interface). */
export interface WgProfile {
  id: string;
  name: string;
  interfaceName: string;
  address: string[];
  dns: string[];
  endpoint?: string;
  allowedIps: string[];
  /** We never surface the private key back to the UI after import. */
  hasPrivateKey: boolean;
}

/** `uci get {config, type}` → `{ values: { <sid>: {…} } }` */
export type UciSectionMap = Record<
  string,
  { '.name': string; '.type': string; '.index': number; '.anonymous': boolean } & Record<
    string,
    unknown
  >
>;

/** Minimal zod-like validation result, hand-rolled (this repo has no runtime deps). */
export interface SchemaIssue {
  path: (string | number)[];
  message: string;
}
export type SafeParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: SchemaIssue[] } };
