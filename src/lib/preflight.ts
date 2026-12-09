// Travel preflight I/O glue: read the installed-package index (software.ts)
// and run the fixed driver-install command lines. Pure derivation lives in
// ./travel/preflight (tested there); the install commands below must match
// the rpcd ACL grants EXACTLY.

import { call } from './ubus';
import { installedIndex } from './software';
import {
  MODEM_PKGS,
  TETHER_PKGS,
  derivePreflight,
  type Preflight,
} from './travel/preflight';

export type { Preflight, PreflightBundle } from './travel/preflight';
export { MODEM_PKGS, TETHER_PKGS, derivePreflight };

export async function getPreflight(): Promise<Preflight> {
  return derivePreflight(await installedIndex());
}

interface ExecResult {
  code: number;
  stdout?: string;
  stderr?: string;
}

async function run(command: string, params: string[]): Promise<ExecResult> {
  return call<ExecResult>('file', 'exec', { command, params });
}

async function installPkgs(mgr: 'apk' | 'opkg', pkgs: readonly string[]): Promise<void> {
  // Refresh the index first (grants for update already exist), then install.
  const upd = await run(mgr, ['update']);
  if (upd.code !== 0) {
    throw new Error(
      'Could not refresh the package list — is the router online? ' +
        String(upd.stderr ?? '').slice(0, 160),
    );
  }
  const r =
    mgr === 'apk'
      ? await run('apk', ['add', ...pkgs])
      : await run('opkg', ['install', ...pkgs]);
  if (r.code !== 0) {
    throw new Error('Driver install failed: ' + String(r.stderr ?? r.stdout ?? '').slice(0, 200));
  }
}

export async function installTetherDrivers(p: Preflight): Promise<void> {
  if (!p.mgr) throw new Error('Package manager not reachable');
  await installPkgs(p.mgr, TETHER_PKGS);
}

export async function installModemDrivers(p: Preflight): Promise<void> {
  if (!p.mgr) throw new Error('Package manager not reachable');
  await installPkgs(p.mgr, MODEM_PKGS);
}
