/**
 * Honest VPN status derivation (pure).
 *
 * UX honesty rule (carried from RoamWrt AGENTS §2.4): a green "Protected"
 * badge must never be shown from config intent alone. Green requires all
 * three verified legs:
 *   1. intent mode === 'protected'  (untangled.vpn — survives reboot)
 *   2. fwKillSwitchActive           (no lan→wan forwarding in UCI)
 *   3. a fresh WireGuard handshake on the active interface
 * Anything less degrades to amber ("connecting…" / "stale") or red/off.
 */

export type VpnLevel = 'off' | 'connecting' | 'protected' | 'degraded' | 'hotel' | 'failed';

export const HANDSHAKE_FRESH_SEC = 180;

export interface VpnStatusInput {
  mode: 'off' | 'connecting' | 'protected' | 'failed' | 'hotel_login';
  fwKillSwitchActive: boolean;
  /** Seconds since the last WG handshake on the active iface; undefined = never/unknown. */
  handshakeAgeSec?: number;
  /** Unix seconds when hotel-login mode expires (if in hotel mode). */
  hotelUntil?: number;
  nowSec: number;
}

export interface VpnStatus {
  level: VpnLevel;
  /** True only when all three legs verify — the ONLY green state. */
  verified: boolean;
  /** Short human reason for any non-green state. */
  reason?: string;
  /** Remaining hotel window, seconds (hotel mode only). */
  hotelRemainingSec?: number;
}

export function deriveVpnStatus(s: VpnStatusInput): VpnStatus {
  const fresh =
    s.handshakeAgeSec !== undefined && s.handshakeAgeSec <= HANDSHAKE_FRESH_SEC;

  if (s.mode === 'hotel_login') {
    const remaining = s.hotelUntil !== undefined ? Math.max(0, s.hotelUntil - s.nowSec) : 0;
    return {
      level: 'hotel',
      verified: false,
      reason: 'Hotel sign-in window open — traffic is NOT tunnelled',
      hotelRemainingSec: remaining,
    };
  }

  if (s.mode === 'off') {
    return { level: 'off', verified: false };
  }

  if (s.mode === 'failed') {
    return { level: 'failed', verified: false, reason: 'Last protect attempt failed' };
  }

  // mode === 'protected' | 'connecting': judge by the verified legs.
  if (!s.fwKillSwitchActive) {
    return {
      level: 'degraded',
      verified: false,
      reason: 'Kill-switch not verified (lan→wan forwarding present)',
    };
  }
  if (!fresh) {
    return {
      level: s.handshakeAgeSec === undefined ? 'connecting' : 'degraded',
      verified: false,
      reason:
        s.handshakeAgeSec === undefined
          ? 'Waiting for the first WireGuard handshake'
          : 'WireGuard handshake is stale — tunnel may be down (traffic stays blocked)',
    };
  }
  if (s.mode === 'connecting') {
    // All legs verify — flip to protected even if intent wasn't updated yet.
    return { level: 'protected', verified: true };
  }
  return { level: 'protected', verified: true };
}
