import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { MongoClient } from 'mongodb';
import { DatabaseClientService } from '../../../backend/src/database/database-client.service';
import { DatabaseConfigService } from '../../../backend/src/database/database-config.module';
import { DatabaseStartupError } from '../../../backend/src/database/database-startup.error';

test('classifies nested topology failures without retaining secrets or raw causes', () => {
  const sentinel = 'synthetic-secret-do-not-log';
  const cases = [
    [{ code: 18 }, 'DATABASE_AUTHENTICATION_FAILED'],
    [{ code: 13 }, 'DATABASE_AUTHORIZATION_FAILED'],
    [{ code: 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR' }, 'TLS_HANDSHAKE_FAILED'],
    [{ code: 'CERT_HAS_EXPIRED' }, 'TLS_HANDSHAKE_FAILED'],
    [{ code: 'ENOTFOUND' }, 'DNS_LOOKUP_FAILED'],
    [{ code: 'ECONNREFUSED', syscall: 'querySrv' }, 'DNS_LOOKUP_FAILED'],
    [{ code: 'ECONNREFUSED' }, 'NETWORK_CONNECTION_FAILED'],
    [{ code: 'ETIMEDOUT' }, 'SERVER_SELECTION_TIMEOUT'],
  ] as const;
  for (const [cause, reason] of cases) {
    const failure = new DatabaseStartupError({
      name: 'MongoServerSelectionError',
      message: `mongodb://user:${sentinel}@unreachable.invalid/`,
      reason: { servers: new Map([['unreachable.invalid', { error: { ...cause, message: sentinel } }]]) },
    });
    assert.equal(failure.reason, reason);
    assert.equal(failure.cause, undefined);
    assert.doesNotMatch(`${failure.stack} ${JSON.stringify(failure)}`, /synthetic-secret|unreachable\.invalid|mongodb:\/\//);
  }
});

test('handles unknown and cyclic driver failures with a fixed safe message', () => {
  const raw: Record<string, unknown> = { message: 'sensitive failure' };
  raw.cause = raw;
  for (const value of [undefined, 'sensitive failure', raw]) {
    const failure = new DatabaseStartupError(value);
    assert.equal(failure.reason, 'DATABASE_STARTUP_FAILED');
    assert.doesNotMatch(failure.message, /sensitive/);
  }
});

test('database startup closes the failed driver and throws only a safe classification', async () => {
  const connect = mock.method(MongoClient.prototype, 'connect', async () => {
    throw Object.assign(new Error('synthetic-secret-do-not-log'), { code: 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR' });
  });
  const close = mock.method(MongoClient.prototype, 'close', async () => undefined);
  const config = {
    enabled: true, uri: 'mongodb://synthetic:synthetic-secret-do-not-log@127.0.0.1:27017',
    name: '179fc_unit_local', connectTimeoutMs: 100,
  } as DatabaseConfigService;
  const service = new DatabaseClientService(config);
  try {
    await assert.rejects(service.onModuleInit(), (error: unknown) => {
      assert.ok(error instanceof DatabaseStartupError);
      assert.equal(error.reason, 'TLS_HANDSHAKE_FAILED');
      assert.doesNotMatch(`${error.stack}`, /synthetic-secret|mongodb:\/\//);
      return true;
    });
    assert.equal(close.mock.callCount(), 1);
    assert.equal(await service.getReadiness(), 'not_ready');
  } finally {
    connect.mock.restore();
    close.mock.restore();
    await service.onModuleDestroy();
  }
});
