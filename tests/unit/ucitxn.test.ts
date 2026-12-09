import { describe, expect, it } from 'vitest';
import {
  ApplyBusyError,
  UBUS_NO_DATA,
  UBUS_PERMISSION_DENIED,
  UciTxn,
  applyWithRollback,
  type UbusCall,
} from '../../src/lib/travel/ucitxn';

interface Call {
  obj: string;
  method: string;
  params: Record<string, unknown>;
}

/** Shape-compatible with ubus.ts UbusError (ucitxn matches it structurally). */
class UbusError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
    this.name = 'UbusError';
  }
}

/** Fake ubus transport: handler returns the result, or an Error to throw. */
function fakeUbus(handler: (c: Call) => unknown) {
  const calls: Call[] = [];
  const call = (async (obj: string, method: string, params: Record<string, unknown> = {}) => {
    const c = { obj, method, params };
    calls.push(c);
    const out = handler(c);
    if (out instanceof Error) throw out;
    return out;
  }) as UbusCall;
  return { call, calls };
}

const noData = () => new UbusError(UBUS_NO_DATA, 'No data');
const denied = () => new UbusError(UBUS_PERMISSION_DENIED, 'Permission denied');

describe('UciTxn', () => {
  it('stage → changes → apply → confirm (happy path)', async () => {
    const { call, calls } = fakeUbus((c) => {
      if (c.method === 'changes') return { changes: [['set', 'global', 'trm_debug', '1']] };
      return {};
    });
    const txn = new UciTxn(call, { timeoutSec: 42 });
    await txn.stage([
      { op: 'set', config: 'travelmate', section: 'global', values: { trm_debug: '1' } },
    ]);
    const diff = await txn.changes();
    expect(diff.total).toBe(1);
    expect(diff.byConfig.travelmate).toEqual([['set', 'global', 'trm_debug', '1']]);
    await txn.apply();
    await txn.confirm();
    const seq = calls.map((c) => c.method);
    expect(seq).toEqual(['set', 'changes', 'apply', 'confirm']);
    const applyCall = calls.find((c) => c.method === 'apply')!;
    expect(applyCall.params).toEqual({ rollback: true, timeout: 42 });
  });

  it('apply with nothing staged → status 5 → noop success, no confirm sent', async () => {
    const { call, calls } = fakeUbus((c) => (c.method === 'apply' ? noData() : {}));
    const txn = new UciTxn(call);
    await txn.apply();
    await txn.confirm(); // settled; must not call out
    expect(calls.map((c) => c.method)).toEqual(['apply']);
  });

  it('confirm after auto-rollback (status 5) throws a user-facing error', async () => {
    const { call } = fakeUbus((c) => (c.method === 'confirm' ? noData() : {}));
    const txn = new UciTxn(call);
    await txn.stage([
      { op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } },
    ]);
    await txn.apply();
    await expect(txn.confirm()).rejects.toThrow(/automatically reverted/i);
  });

  it('second apply pending → status 6 → ApplyBusyError', async () => {
    const { call } = fakeUbus((c) => (c.method === 'apply' ? denied() : {}));
    const txn = new UciTxn(call);
    await txn.stage([
      { op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } },
    ]);
    await expect(txn.apply()).rejects.toBeInstanceOf(ApplyBusyError);
  });

  it('rollback() before apply reverts staged configs only', async () => {
    const { call, calls } = fakeUbus(() => ({}));
    const txn = new UciTxn(call);
    await txn.stage([
      { op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } },
      { op: 'set', config: 'wireless', section: 's', values: { y: '1' } },
    ]);
    await txn.rollback();
    const reverts = calls.filter((c) => c.method === 'revert').map((c) => c.params.config);
    expect(reverts.sort()).toEqual(['travelmate', 'wireless']);
    expect(calls.some((c) => c.method === 'rollback')).toBe(false);
  });

  it('rollback() after apply calls uci rollback', async () => {
    const { call, calls } = fakeUbus(() => ({}));
    const txn = new UciTxn(call);
    await txn.stage([
      { op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } },
    ]);
    await txn.apply();
    await txn.rollback();
    expect(calls.map((c) => c.method)).toEqual(['set', 'apply', 'rollback']);
  });

  it('op:add captures returned section name', async () => {
    const { call } = fakeUbus((c) => (c.method === 'add' ? { section: 'cfg0254f8' } : {}));
    const txn = new UciTxn(call);
    await txn.stage([{ op: 'add', config: 'travelmate', type: 'uplink', values: { ssid: 'X' } }]);
    expect(txn.added).toEqual([{ config: 'travelmate', section: 'cfg0254f8' }]);
  });

  it('clamps timeout into [30,300]', async () => {
    const { call, calls } = fakeUbus(() => ({}));
    await new UciTxn(call, { timeoutSec: 5 }).apply().catch(() => {});
    await new UciTxn(call, { timeoutSec: 9999 }).apply().catch(() => {});
    const applies = calls.filter((c) => c.method === 'apply').map((c) => c.params.timeout);
    expect(applies).toEqual([30, 300]);
  });
});

describe('applyWithRollback', () => {
  it('rolls back when verify() rejects', async () => {
    const { call, calls } = fakeUbus((c) =>
      c.method === 'changes' ? { changes: [['set', 's', 'o', 'v']] } : {},
    );
    const progress: string[] = [];
    await expect(
      applyWithRollback(
        call,
        [{ op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } }],
        {
          verify: async () => {
            throw new Error('still unreachable');
          },
          onProgress: (p) => progress.push(p),
        },
      ),
    ).rejects.toThrow(/rolled back/i);
    expect(calls.map((c) => c.method)).toEqual(['set', 'changes', 'apply', 'rollback']);
    expect(calls.some((c) => c.method === 'confirm')).toBe(false);
    expect(progress).toEqual(['staging', 'applying', 'verifying', 'rolling-back', 'reverted']);
  });

  it('confirms when verify() resolves', async () => {
    const { call, calls } = fakeUbus((c) =>
      c.method === 'changes' ? { changes: [['set', 'global', 'x', '1']] } : {},
    );
    const diff = await applyWithRollback(
      call,
      [{ op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } }],
      { verify: async () => {} },
    );
    expect(calls.map((c) => c.method)).toEqual(['set', 'changes', 'apply', 'confirm']);
    expect(diff.total).toBe(1);
  });

  it('skips apply when the staged diff is empty', async () => {
    const { call, calls } = fakeUbus((c) => (c.method === 'changes' ? { changes: [] } : {}));
    const progress: string[] = [];
    const diff = await applyWithRollback(
      call,
      [{ op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } }],
      {
        verify: async () => {
          throw new Error('must not run');
        },
        onProgress: (p) => progress.push(p),
      },
    );
    expect(diff.total).toBe(0);
    expect(calls.map((c) => c.method)).toEqual(['set', 'changes', 'revert']);
    expect(progress).toEqual(['staging', 'done']);
  });

  it('retries once on transport failure during apply', async () => {
    let applyAttempts = 0;
    const { call, calls } = fakeUbus((c) => {
      if (c.method === 'apply' && applyAttempts++ === 0) return new TypeError('fetch failed');
      if (c.method === 'changes') return { changes: [['set', 'global', 'x', '1']] };
      return {};
    });
    await applyWithRollback(call, [
      { op: 'set', config: 'travelmate', section: 'global', values: { x: '1' } },
    ]);
    expect(calls.filter((c) => c.method === 'apply').length).toBe(2);
    expect(calls.at(-1)?.method).toBe('confirm');
  });
});
