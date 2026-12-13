import assert from 'node:assert/strict';
import { INestApplication } from '@nestjs/common';
import { authTestConfig } from '../fixtures/auth-config';
import { Test } from '@nestjs/testing';
import { after, before, describe, it } from 'node:test';
import { decode, sign } from 'jsonwebtoken';
import request from 'supertest';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { AccountRepository, LoginAccount } from '../../../backend/src/auth/account.repository';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { AuthModule } from '../../../backend/src/auth/auth.module';
import { authUnavailable } from '../../../backend/src/auth/auth.errors';
import { hashPassword } from '../../../backend/src/auth/password';
import { RefreshSessionRepository } from '../../../backend/src/auth/refresh-session.repository';
import { randomUUID } from 'node:crypto';

const secret = 'synthetic-http-signing-key-do-not-use-in-production';
const password = '  Synthetic password \u00e9  ';
const publicAccount = { id: 'synthetic-account', role: 'club_admin' as const, memberId: 'synthetic-member' };

describe('JWT HTTP contract', { timeout: 30000 }, () => {
  let app: INestApplication;
  let account: LoginAccount | null;
  let storedHash: string;
  let lookupCount = 0;
  let failure: Error | undefined;
  const logs: string[] = [];
  const tokens = new AccessTokenService(authTestConfig({ JWT_SECRET: secret }));
  const lookup = async () => {
    if (failure) throw failure;
    return account;
  };

  before(async () => {
    storedHash = await hashPassword(password);
    account = { ...publicAccount, passwordHash: storedHash };
    const module = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(AccountRepository).useValue({
        findByIdentifier: async (identifier: string) => {
          lookupCount++;
          return ['synthetic@example.invalid', 'synthetic-user'].includes(identifier) ? lookup() : null;
        },
        findById: lookup,
      })
      .overrideProvider(RefreshSessionRepository).useValue({
        create: async (accountId: string, ttl: number) => ({
          session: { _id: randomUUID(), accountId, expiresAt: new Date(Date.now() + ttl * 1000) },
          refreshToken: 'synthetic-not-a-real-refresh-token',
        }),
      })
      .overrideProvider(AccessTokenService).useValue(tokens).compile();
    app = module.createNestApplication();
    const capture = (...values: unknown[]) => { logs.push(values.map(String).join(' ')); };
    app.useLogger({ log: capture, error: capture, warn: capture, debug: capture, verbose: capture });
    configureHttpApplication(app);
    await app.init();
  });

  after(async () => {
    await app?.close();
    assert.doesNotMatch(logs.join('\n'), /Synthetic password|synthetic-http-signing-key|scrypt\$|sensitive-driver-sentinel|Bearer ey/);
  });

  it('accepts normalized email/username, issues minimal expiring JWT and re-reads current account', async () => {
    for (const identifier of ['  SYNTHETIC@EXAMPLE.INVALID ', 'SYNTHETIC-USER']) {
      const result = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier, password }).expect(200).expect('Cache-Control', 'no-store');
      assert.deepEqual(Object.keys(result.body).sort(), ['accessToken', 'expiresIn', 'refreshExpiresIn', 'refreshToken', 'sessionId', 'tokenType']);
      assert.equal(result.body.tokenType, 'Bearer');
      assert.equal(result.body.expiresIn, 900);
      const claims = decode(result.body.accessToken) as Record<string, unknown>;
      assert.deepEqual(Object.keys(claims).sort(), ['aud', 'exp', 'iat', 'iss', 'role', 'sub']);
      assert.equal(claims.sub, publicAccount.id);
      assert.equal(claims.role, 'club_admin');
      const me = await request(app.getHttpServer()).get('/v1/auth/me')
        .set('Authorization', `Bearer ${result.body.accessToken}`).expect(200).expect('Cache-Control', 'no-store');
      assert.deepEqual(me.body, publicAccount);
      account = { ...publicAccount, role: 'member', passwordHash: storedHash };
      const updated = await request(app.getHttpServer()).get('/v1/auth/me')
        .set('Authorization', `Bearer ${result.body.accessToken}`).expect(200);
      assert.equal(updated.body.role, 'member');
      account = { ...publicAccount, passwordHash: storedHash };
    }
  });

  it('rejects bad payloads before lookup and never echoes values or unknown field names', async () => {
    const beforeCount = lookupCount;
    const invalid = [
      {}, { identifier: null, password }, { identifier: {}, password },
      { identifier: ['synthetic-user'], password }, { identifier: '   ', password },
      { identifier: 'a'.repeat(255), password }, { identifier: 'synthetic-user', password: null },
      { identifier: 'synthetic-user', password: '' }, { identifier: 'synthetic-user', password: 123 },
      { identifier: 'synthetic-user', password: 'x'.repeat(1025) },
      { identifier: 'synthetic-user', password: '\u{1F600}'.repeat(513) },
      { identifier: 'synthetic-user', password, 'sensitive-driver-sentinel': true },
      [], ['synthetic-user', password],
    ];
    for (const payload of invalid) {
      const response = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send(payload).expect(400).expect('Cache-Control', 'no-store');
      assert.deepEqual(response.body, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Check your sign-in details.' });
    }
    assert.equal(lookupCount, beforeCount);
    const malformed = await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .set('Content-Type', 'application/json').send('{"password":"sensitive-driver-sentinel",oops}')
      .expect(400).expect('Cache-Control', 'no-store');
    assert.deepEqual(malformed.body, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Check your sign-in details.' });
    await request(app.getHttpServer()).post('/V1/AUTH/sign-in')
      .set('Content-Type', 'application/json').send('{"password":"sensitive-driver-sentinel",oops}')
      .expect(400).expect('Cache-Control', 'no-store');
    await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'synthetic-user', password: 'x'.repeat(110000) })
      .expect(413).expect('Cache-Control', 'no-store');
    assert.equal(lookupCount, beforeCount);
  });

  it('returns identical errors for absent account, wrong password, legacy and corrupt hashes', async () => {
    const cases = [
      ['missing-user', password, storedHash],
      ['synthetic-user', 'wrong', storedHash],
      ['synthetic-user', password.trim(), storedHash],
      ['synthetic-user', password, undefined],
      ['synthetic-user', password, 'invalid-hash'],
    ];
    for (const [identifier, candidate, passwordHash] of cases) {
      account = { ...publicAccount, passwordHash };
      const response = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier, password: candidate }).expect(401).expect('Cache-Control', 'no-store');
      assert.deepEqual(response.body, {
        statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'Email or username, or password is incorrect.',
      });
    }
    account = { ...publicAccount, passwordHash: storedHash };
  });

  it('returns the same safe 401 for missing, malformed, forged, expired and deleted-account tokens', async () => {
    const expired = sign({ role: 'club_admin' }, secret, {
      subject: publicAccount.id, issuer: '179fc-mms', audience: '179fc-mms-api', expiresIn: -1,
    });
    for (const header of [undefined, 'Basic abc', 'Bearer malformed', `Bearer ${expired}`, `Bearer ${tokens.issue(publicAccount)}x`]) {
      const call = request(app.getHttpServer()).get('/v1/auth/me');
      if (header) call.set('Authorization', header);
      const response = await call.expect(401).expect('Cache-Control', 'no-store');
      assert.deepEqual(response.body, { statusCode: 401, code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' });
    }
    account = null;
    const response = await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', `Bearer ${tokens.issue(publicAccount)}`).expect(401);
    assert.equal(response.body.code, 'UNAUTHENTICATED');
    account = { ...publicAccount, passwordHash: storedHash };
  });

  it('sanitizes outages and unexpected exceptions without caching or logging private details', async () => {
    for (const error of [authUnavailable(), new Error('sensitive-driver-sentinel')]) {
      failure = error;
      const status = 'getStatus' in error ? 503 : 500;
      const response = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier: 'synthetic-user', password }).expect(status).expect('Cache-Control', 'no-store');
      assert.equal(response.body.code, status === 503 ? 'AUTH_UNAVAILABLE' : 'INTERNAL_ERROR');
      assert.doesNotMatch(JSON.stringify(response.body), /sensitive-driver-sentinel|stack|scrypt\$/);
    }
    failure = undefined;
  });
});

it('returns safe unavailable errors before lookup when the signing secret is absent', async () => {
  let calls = 0;
  const module = await Test.createTestingModule({ imports: [AuthModule] })
    .overrideProvider(AccessTokenService).useValue(new AccessTokenService(authTestConfig()))
    .overrideProvider(AccountRepository).useValue({ findByIdentifier: () => { calls++; return null; } })
    .compile();
  const app = module.createNestApplication({ logger: false });
  configureHttpApplication(app);
  try {
    await app.init();
    const response = await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'synthetic-user', password }).expect(503).expect('Cache-Control', 'no-store');
    assert.equal(response.body.code, 'AUTH_UNAVAILABLE');
    assert.equal(calls, 0);
    await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', 'Bearer a.b.c').expect(503).expect('Cache-Control', 'no-store');
  } finally {
    await app.close();
  }
});
