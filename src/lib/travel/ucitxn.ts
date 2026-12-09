/**
 * Transactional UCI write primitive for network-affecting configs.
 *
 * Flow (verified against rpcd on OpenWrt 25.12, RoamWrt
 * docs/rpc-capabilities.md §2.14):
 *
 *   stage(set/add/delete)  — per-session delta, nothing on disk
 *     → changes()           — show diff for user confirmation
 *     → apply{rollback:true,timeout}  — commits + reload_config, rpcd
 *                                       starts an auto-rollback timer
 *     → verify()            — caller re-establishes connectivity
 *     → confirm()           — cancel the timer, keep changes
 *       OR rollback()       — revert immediately
 *       OR do nothing       — rpcd auto-reverts at timeout
 *
 * Observed semantics:
 *   • apply/confirm/rollback with nothing pending → status 5 (NO_DATA):
 *     treated as idempotent-noop here, NOT an error.
 *   • a second apply while one is pending → status 6: surfaced as
 *     ApplyBusyError.
 *   • apply triggers reload_config and may block several seconds and/or
 *     bounce the HTTP keep-alive connection; retry transport once.
 *   • rollback does NOT invalidate the session.
 *
 * Relationship to ubus.ts: the quick-save helpers there (uciSet +
 * uciApply/uciApplyRollback with module-level staged tracking) stay the
 * right tool for low-risk configs. The travel layer's firewall/network
 * mutations (kill-switch engage/disengage) MUST go through
 * applyWithRollback() so the stage→diff→apply→verify→confirm sequence is
 * atomic per transaction. Note `uci apply` alone does not reliably rebuild
 * fw4's ruleset for added/removed rules — callers touching `firewall`
 * should reload the firewall service inside their verify() step (same
 * reason ubus.ts firewallApply() exists).
 *
 * The ubus transport is injected (`UbusCall`) so this module stays
 * testable and free of app-state imports.
 */

import { RedactedError, redact } from './redact';

export type UbusCall = <T = unknown>(
  object: string,
  method: string,
  params?: Record<string, unknown>,
) => Promise<T>;

/** ubus_msg_status codes this module cares about. */
export const UBUS_NO_DATA = 5;
export const UBUS_PERMISSION_DENIED = 6;

/** Keep LONGER than the UI confirm countdown (confirm.ts, 90s) so a
 *  last-second "Keep" reaches the router before it auto-reverts. */
export const DEFAULT_APPLY_TIMEOUT = 120;

export type UciChangeTuple =
  | ['set', string, string, string | string[]]
  | ['add', string, string]
  | ['remove', string]
  | ['remove', string, string]
  | ['order', string, string]
  | ['rename', string, string, string]
  | [string, ...string[]];

export interface UciDiff {
  byConfig: Record<string, UciChangeTuple[]>;
  total: number;
}

export type UciStageOp =
  | {
      op: 'set';
      config: string;
      section: string;
      values: Record<string, string | string[]>;
    }
  | {
      op: 'add';
      config: string;
      type: string;
      name?: string;
      values?: Record<string, string | string[]>;
    }
  | {
      op: 'delete';
      config: string;
      section: string;
      option?: string;
      options?: string[];
    }
  | {
      op: 'order';
      config: string;
      sections: string[];
    };

export class ApplyBusyError extends RedactedError {
  constructor() {
    super('Another configuration apply is already in progress');
    this.name = 'ApplyBusyError';
  }
}

export interface UciTxnOptions {
  timeoutSec?: number;
}

export type ApplyProgress =
  | 'staging'
  | 'applying'
  | 'verifying'
  | 'confirming'
  | 'rolling-back'
  | 'done'
  | 'reverted';

/** Structural match for ubus.ts UbusError, so this module (and the whole
 *  travel/ dir) stays importable outside the browser (vitest, node). */
function ubusStatus(e: unknown): number | undefined {
  if (e instanceof Error && e.name === 'UbusError') {
    const code = (e as Error & { code?: unknown }).code;
    if (typeof code === 'number') return code;
  }
  return undefined;
}

async function callAllowNoData(
  call: UbusCall,
  method: string,
  params: Record<string, unknown>,
): Promise<'ok' | 'noop'> {
  try {
    await call('uci', method, params);
    return 'ok';
  } catch (e) {
    if (ubusStatus(e) === UBUS_NO_DATA) return 'noop';
    throw e;
  }
}

/**
 * Thin per-attempt handle around the apply/confirm/rollback window. One
 * instance per user-initiated save; discard after confirm/rollback.
 */
export class UciTxn {
  private readonly call: UbusCall;
  private readonly configs = new Set<string>();
  private readonly addedSections: Array<{ config: string; section: string }> = [];
  private readonly timeoutSec: number;
  private applied = false;
  private settled = false;

  constructor(call: UbusCall, opts: UciTxnOptions = {}) {
    this.call = call;
    this.timeoutSec = Math.max(30, Math.min(300, opts.timeoutSec ?? DEFAULT_APPLY_TIMEOUT));
  }

  /** Section names created via `op:'add'` during this txn. */
  get added(): ReadonlyArray<{ config: string; section: string }> {
    return this.addedSections;
  }

  async stage(ops: UciStageOp[]): Promise<void> {
    for (const op of ops) {
      this.configs.add(op.config);
      switch (op.op) {
        case 'set':
          await this.call('uci', 'set', {
            config: op.config,
            section: op.section,
            values: op.values,
          });
          break;
        case 'add': {
          const r = await this.call<{ section?: string }>('uci', 'add', {
            config: op.config,
            type: op.type,
            ...(op.name ? { name: op.name } : {}),
            ...(op.values ? { values: op.values } : {}),
          });
          if (r.section) this.addedSections.push({ config: op.config, section: r.section });
          break;
        }
        case 'delete':
          await this.call('uci', 'delete', {
            config: op.config,
            section: op.section,
            ...(op.option ? { option: op.option } : {}),
            ...(op.options ? { options: op.options } : {}),
          });
          break;
        case 'order':
          await this.call('uci', 'order', {
            config: op.config,
            sections: op.sections,
          });
          break;
      }
    }
  }

  async changes(): Promise<UciDiff> {
    const byConfig: Record<string, UciChangeTuple[]> = {};
    let total = 0;
    for (const cfg of this.configs) {
      const r = await this.call<{ changes?: UciChangeTuple[] }>('uci', 'changes', {
        config: cfg,
      });
      const list = r.changes ?? [];
      byConfig[cfg] = list;
      total += list.length;
    }
    return { byConfig, total };
  }

  /** Discard all staged (unapplied) changes for touched configs. */
  async revertStaged(): Promise<void> {
    for (const cfg of this.configs) {
      await callAllowNoData(this.call, 'revert', { config: cfg });
    }
  }

  /**
   * Commit staged changes with rpcd auto-rollback armed. Caller must
   * follow with `confirm()` (keep) or `rollback()` (discard) within
   * `timeoutSec` seconds.
   */
  async apply(): Promise<void> {
    if (this.applied) throw new RedactedError('UciTxn: apply() already called');
    try {
      await retryOnce(() =>
        this.call('uci', 'apply', { rollback: true, timeout: this.timeoutSec }),
      );
      this.applied = true;
    } catch (e) {
      if (ubusStatus(e) === UBUS_NO_DATA) {
        // Nothing was staged — treat as a no-op success.
        this.applied = true;
        this.settled = true;
        return;
      }
      if (ubusStatus(e) === UBUS_PERMISSION_DENIED) {
        // Status 6 here means "another apply pending" (verified), not
        // an ACL denial — ACL denials surface as -32002 before this.
        throw new ApplyBusyError();
      }
      // Clean up our staged delta so we don't leak it into a later apply.
      await this.revertStaged().catch(() => {});
      throw e;
    }
  }

  async confirm(): Promise<void> {
    if (!this.applied || this.settled) return;
    const r = await retryOnce(() => callAllowNoData(this.call, 'confirm', {}));
    this.settled = true;
    if (r === 'noop') {
      // Timer already fired — the config has been auto-reverted.
      throw new RedactedError(
        'Configuration was automatically reverted (confirm window elapsed)',
      );
    }
  }

  async rollback(): Promise<void> {
    if (this.settled) return;
    if (this.applied) {
      await retryOnce(() => callAllowNoData(this.call, 'rollback', {}));
    } else {
      await this.revertStaged();
    }
    this.settled = true;
  }
}

/**
 * High-level helper: stage → diff → apply → verify → confirm, with
 * automatic rollback on verify failure or thrown error.
 */
export async function applyWithRollback(
  call: UbusCall,
  ops: UciStageOp[],
  opts: {
    timeoutSec?: number;
    verify?: () => Promise<void>;
    onProgress?: (p: ApplyProgress) => void;
    onDiff?: (diff: UciDiff) => void;
  } = {},
): Promise<UciDiff> {
  const txn = new UciTxn(call, { timeoutSec: opts.timeoutSec });
  const emit = opts.onProgress ?? (() => {});

  emit('staging');
  await txn.stage(ops);
  const diff = await txn.changes();
  opts.onDiff?.(diff);

  // Nothing actually changed vs committed state (e.g. a stale UI toggle
  // re-staged a value that another tab/travelmate already committed).
  // Skip apply entirely: calling it would at best NO_DATA, at worst arm
  // a rollback timer and fire reload_config for no reason.
  if (diff.total === 0) {
    await txn.revertStaged().catch(() => {});
    emit('done');
    return diff;
  }

  emit('applying');
  await txn.apply();

  if (opts.verify) {
    emit('verifying');
    try {
      await opts.verify();
    } catch (e) {
      emit('rolling-back');
      await txn.rollback().catch(() => {});
      emit('reverted');
      throw new RedactedError('Verification failed; changes rolled back', redact(String(e)));
    }
  }

  emit('confirming');
  await txn.confirm();
  emit('done');
  return diff;
}

/** Retry once on transient transport failure around apply/reload_config. */
async function retryOnce<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/Network error|fetch failed|ECONNRESET|socket hang up|Failed to fetch/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 600));
      return fn();
    }
    throw e;
  }
}
