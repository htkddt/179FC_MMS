import assert from 'node:assert/strict';
import test from 'node:test';
import { RefreshSessionService } from '../../../backend/src/auth/refresh-session.service';
import { authTestConfig } from '../fixtures/auth-config';

test('refresh expiry defaults to seven days and rejects unsafe configuration without echoing it', () => {
  const make = (value?: unknown) => new RefreshSessionService(
    authTestConfig(value === undefined ? {} : { JWT_REFRESH_TTL_SECONDS: value }),
    {} as any, {} as any, {} as any,
  );
  assert.equal(make().ttlSeconds, 604800);
  for (const ttl of ['3600', '2592000']) assert.equal(make(ttl).ttlSeconds, Number(ttl));
  for (const ttl of ['', '3599', '2592001', 'Infinity', 'sensitive-config-value', '3600.5', '-1']) {
    assert.throws(() => make(ttl), error => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Invalid refresh configuration. Check JWT_REFRESH_TTL_SECONDS.');
      return true;
    });
  }
});
