import assert from 'node:assert/strict';
import test from 'node:test';
import { authTestConfig } from '../fixtures/auth-config';
import { sign } from 'jsonwebtoken';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { hashPassword, verifyPassword } from '../../../backend/src/auth/password';

const testSecret = 'synthetic-test-key-never-use-in-production-179fc';
const service = () => new AccessTokenService(authTestConfig({ JWT_SECRET: testSecret }));
const account = { id: 'synthetic-account', role: 'member' as const, memberId: 'synthetic-member' };

test('JWT configuration never falls back to a signing key or echoes invalid configuration', () => {
  const missing = new AccessTokenService(authTestConfig());
  assert.throws(() => missing.issue(account), /temporarily unavailable/);
  for (const config of [
    { JWT_SECRET: 'sensitive-invalid' },
    { JWT_SECRET: '' },
    { JWT_SECRET: ' '.repeat(32) },
    { JWT_SECRET: testSecret, JWT_ACCESS_TTL_SECONDS: '0' },
    { JWT_SECRET: testSecret, JWT_ACCESS_TTL_SECONDS: '3601' },
    { JWT_SECRET: testSecret, JWT_ACCESS_TTL_SECONDS: '60.5' },
    { JWT_SECRET: testSecret, JWT_ACCESS_TTL_SECONDS: 'Infinity' },
  ]) {
    assert.throws(() => new AccessTokenService(authTestConfig(config)), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Invalid JWT configuration/);
      assert.doesNotMatch(error.message, /sensitive-invalid|synthetic-test-key/);
      return true;
    });
  }
});

test('verifies a signed access token and rejects algorithm, issuer, audience and required-claim attacks', () => {
  const tokens = service();
  assert.equal(tokens.subject(tokens.issue(account)), account.id);
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: account.id, role: 'member', iat: now, exp: now + 900, iss: '179fc-mms', aud: '179fc-mms-api' };
  const invalidClaims = [
    { ...claims, exp: now - 1 }, { ...claims, iss: 'other' }, { ...claims, aud: 'other' },
    { ...claims, sub: '' }, { ...claims, sub: 42 }, { ...claims, role: 'owner' },
    { ...claims, role: undefined }, { ...claims, exp: undefined },
    { ...claims, iat: now + 60 }, { ...claims, exp: now + 3601 },
    { ...claims, nbf: now + 60 }, { ...claims, exp: now + 0.5 },
  ];
  for (const payload of invalidClaims) {
    // Signing raw JSON allows malformed claim types that the signing API otherwise rejects.
    assert.throws(() => tokens.subject(sign(JSON.stringify(payload), testSecret)), /Please sign in/);
  }
  assert.throws(() => tokens.subject(sign(claims, testSecret, { noTimestamp: true })), /Please sign in/);
  for (const token of [
    sign(claims, testSecret, { algorithm: 'HS384' }),
    sign(claims, '', { algorithm: 'none' }),
    sign(claims, 'different-test-signing-key'), 'not-a-jwt',
  ]) assert.throws(() => tokens.subject(token), /Please sign in/);
});

test('scrypt preserves password bytes, randomizes salts and rejects malformed or missing hashes', { timeout: 15000 }, async () => {
  const password = '  Synthetic Password \u00e9  ';
  const first = await hashPassword(password);
  assert.notEqual(first, await hashPassword(password));
  assert.equal(await verifyPassword(password, first), true);
  for (const wrong of [password.trim(), password.toLowerCase(), password.normalize('NFD'), 'wrong']) {
    assert.equal(await verifyPassword(wrong, first), false);
  }
  for (const hash of [undefined, '', '$invalid', `${first}\n`, first.replace('131072', '999999999')]) {
    assert.equal(await verifyPassword(password, hash), false);
  }
});
