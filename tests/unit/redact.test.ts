import { describe, it, expect } from 'vitest';
import { redact, RedactedError } from '../../src/lib/travel/redact';

describe('redact', () => {
  it('redacts WireGuard-style base64 keys', () => {
    const key = 'A'.repeat(43) + '=';
    expect(redact(`PrivateKey = ${key}`)).not.toContain(key);
    expect(redact(`PrivateKey = ${key}`)).toContain('[redacted');
  });

  it('redacts 32-hex ubus session ids', () => {
    const sid = 'deadbeef'.repeat(4);
    expect(redact(`sid=${sid}`)).not.toContain(sid);
  });

  it('redacts key=value style secrets', () => {
    const out = redact("option key 'supersecret' password=hunter2 psk:abc");
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('abc');
  });

  it('passes through non-secret text', () => {
    expect(redact('wlan0: associated 192.168.8.147')).toBe(
      'wlan0: associated 192.168.8.147',
    );
  });

  it('stringifies non-string input before redacting', () => {
    const key = 'B'.repeat(43) + '=';
    const out = redact({ private_key: key });
    expect(out).not.toContain(key);
  });

  it('RedactedError redacts its message and detail', () => {
    const key = 'C'.repeat(43) + '=';
    const err = new RedactedError(`failed with ${key}`, { k: key });
    expect(err.message).not.toContain(key);
    expect(err.detail).not.toContain(key);
  });
});
