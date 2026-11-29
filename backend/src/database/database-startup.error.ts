export type DatabaseFailureReason =
  | 'TLS_HANDSHAKE_FAILED'
  | 'DNS_LOOKUP_FAILED'
  | 'DATABASE_AUTHENTICATION_FAILED'
  | 'DATABASE_AUTHORIZATION_FAILED'
  | 'NETWORK_CONNECTION_FAILED'
  | 'SERVER_SELECTION_TIMEOUT'
  | 'DATABASE_STARTUP_FAILED';

// Driver errors can contain a URI, credential, hostname or an entire topology.
// Inspect known codes, including nested server errors, but never retain raw errors.
function classifyFailure(error: unknown): DatabaseFailureReason {
  const pending: unknown[] = [error];
  const visited = new Set<object>();
  const reasons = new Set<DatabaseFailureReason>();
  while (pending.length > 0 && visited.size < 32) {
    const value = pending.shift();
    if (value === null || typeof value !== 'object' || visited.has(value)) continue;
    visited.add(value);
    const entry = value as Record<string, unknown>;
    const code = entry.code;
    const name = entry.name;
    if (code === 18) reasons.add('DATABASE_AUTHENTICATION_FAILED');
    if (code === 13) reasons.add('DATABASE_AUTHORIZATION_FAILED');
    if (typeof code === 'string') {
      if (/^(ERR_SSL_|ERR_TLS_|CERT_)/.test(code) ||
          ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
            'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(code)) {
        reasons.add('TLS_HANDSHAKE_FAILED');
      } else if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'ESERVFAIL'].includes(code) ||
                 (typeof entry.syscall === 'string' && /^query(Srv|Txt)$/.test(entry.syscall))) {
        reasons.add('DNS_LOOKUP_FAILED');
      } else if (['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code)) {
        reasons.add('NETWORK_CONNECTION_FAILED');
      }
    }
    if (name === 'MongoNetworkError') reasons.add('NETWORK_CONNECTION_FAILED');
    if (name === 'MongoServerSelectionError' || name === 'MongoNetworkTimeoutError' || code === 'ETIMEDOUT') {
      reasons.add('SERVER_SELECTION_TIMEOUT');
    }
    pending.push(entry.cause, entry.reason, entry.error);
    if (entry.servers instanceof Map) {
      for (const server of entry.servers.values()) {
        if (pending.length >= 32) break;
        pending.push(server);
      }
    }
  }
  const priority: DatabaseFailureReason[] = [
    'DATABASE_AUTHENTICATION_FAILED', 'DATABASE_AUTHORIZATION_FAILED',
    'TLS_HANDSHAKE_FAILED', 'DNS_LOOKUP_FAILED', 'NETWORK_CONNECTION_FAILED',
    'SERVER_SELECTION_TIMEOUT',
  ];
  return priority.find(reason => reasons.has(reason)) ?? 'DATABASE_STARTUP_FAILED';
}

export class DatabaseStartupError extends Error {
  readonly reason: DatabaseFailureReason;

  constructor(error: unknown) {
    const reason = classifyFailure(error);
    super(`MongoDB startup failed [${reason}]. Check database configuration and connectivity.`);
    this.name = 'DatabaseStartupError';
    this.reason = reason;
  }
}
