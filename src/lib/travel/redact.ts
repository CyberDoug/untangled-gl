/**
 * Secret redaction for logs, error messages and diagnostics.
 * NEVER log raw ubus payloads without passing through redact().
 */

const PATTERNS: [RegExp, string][] = [
  // WireGuard keys / PSKs: 32 bytes base64 → 43 chars + '='
  [/\b[A-Za-z0-9+/]{43}=/g, '[redacted-key]'],
  // 32-hex ubus session id
  [/\b[a-f0-9]{32}\b/gi, '[redacted-sid]'],
  // key= / password= / psk= / private_key= / secret= style assignments
  [
    /\b(private[_-]?key|preshared[_-]?key|psk|key|password|passwd|secret|token)(["']?\s*[:=]\s*["']?)([^"'\s,}&]+)/gi,
    '$1$2[redacted]',
  ],
];

export function redact(input: unknown): string {
  let s = typeof input === 'string' ? input : JSON.stringify(input);
  for (const [re, repl] of PATTERNS) s = s.replace(re, repl);
  return s;
}

/** Error subclass that redacts its own message + attached detail. */
export class RedactedError extends Error {
  readonly detail?: string;
  constructor(message: string, detail?: unknown) {
    super(redact(message));
    this.name = 'RedactedError';
    if (detail !== undefined) this.detail = redact(detail);
  }
}
