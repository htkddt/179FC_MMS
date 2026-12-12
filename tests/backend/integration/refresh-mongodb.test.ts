import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { decode } from 'jsonwebtoken';
import { MongoClient } from 'mongodb';
import request from 'supertest';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { AccountRepository } from '../../../backend/src/auth/account.repository';
import { authUnavailable } from '../../../backend/src/auth/auth.errors';
import { AuthModule } from '../../../backend/src/auth/auth.module';
import { hashPassword } from '../../../backend/src/auth/password';
import { DatabaseConfigService } from '../../../backend/src/database/database-config.module';
import { DatabaseClientService } from '../../../backend/src/database/database-client.service';
import { authTestConfig } from '../fixtures/auth-config';

test('refresh families persist, rotate atomically and fail closed on reuse/logout/revocation', { timeout: 60000 }, async t => {
  const uri = process.env.DATABASE_TEST_URI ?? 'mongodb://127.0.0.1:27017';
  assert.match(uri, /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/);
  const name = `179fc_refresh_${randomUUID().replaceAll('-', '')}_local`;
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2000, socketTimeoutMS: 5000 });
  let app: INestApplication | undefined;
  t.after(async () => {
    await app?.close();
    try { await client.db(name).dropDatabase(); } finally { await client.close(); }
  });
  await promisify(execFile)('python', ['-c',
    'import sys; sys.path.insert(0, sys.argv[1]); import database_seed as s; s.seed_database(sys.argv[2], sys.argv[3], initialize_only=True)',
    resolve(__dirname, '../../../scripts/database'), uri, name,
  ], { timeout: 15000 });
  await client.connect();
  const db = client.db(name);
  const sessions = db.collection('refresh_sessions');
  const logs: string[] = [];
  const privateValues: string[] = [];
  const password = `  Synthetic ${randomUUID()}  `;
  privateValues.push(password);
  const secret = randomUUID() + randomUUID();
  privateValues.push(secret);
  const start = async () => {
    const module = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(DatabaseConfigService).useValue({ enabled: true, uri, name, connectTimeoutMs: 2000 })
      .overrideProvider(AccessTokenService).useValue(new AccessTokenService(authTestConfig({ JWT_SECRET: secret })))
      .compile();
    const instance = module.createNestApplication();
    const capture = (...values: unknown[]) => logs.push(values.map(String).join(' '));
    instance.useLogger({ log: capture, error: capture, warn: capture, debug: capture, verbose: capture });
    configureHttpApplication(instance);
    await instance.init();
    return instance;
  };
  app = await start();
  const passwordHash = await hashPassword(password);
  privateValues.push(passwordHash);
  await db.collection('accounts').insertMany([
    { id: 'synthetic-owner', memberId: 'synthetic-member', role: 'member', loginIdentifiers: ['synthetic-user'], passwordHash },
    { id: 'synthetic-other', memberId: 'synthetic-other-member', role: 'member', loginIdentifiers: ['synthetic-other'], passwordHash },
  ]);
  const post = (route: string, payload: object) => request(app!.getHttpServer()).post(`/v1/auth/${route}`).send(payload);
  const remember = (body: any) => {
    privateValues.push(body.accessToken, body.refreshToken);
    return body;
  };
  const login = async (identifier = 'synthetic-user') => remember((await post('sign-in', { identifier, password })
    .expect(200).expect('Cache-Control', 'no-store')).body);
  const refresh = async (token: string) => remember((await post('refresh', { refreshToken: token })
    .expect(200).expect('Cache-Control', 'no-store')).body);
  const refused = async (token: string) => {
    const result = await post('refresh', { refreshToken: token }).expect(401).expect('Cache-Control', 'no-store');
    assert.deepEqual(result.body, { statusCode: 401, code: 'UNAUTHENTICATED', message: 'Please sign in to continue.' });
  };
  const digest = (token: string) => createHash('sha256').update(token).digest('hex');

  await t.test('schema stores only hashes, has TTL cleanup, and rejects raw token fields', async () => {
    const issued = await login();
    const row = await sessions.findOne({ _id: issued.sessionId as any });
    assert.ok(row);
    assert.ok(row.currentHash === digest(issued.refreshToken));
    assert.deepEqual(row.usedHashes, []);
    assert.equal(row.rotations, 0);
    assert.equal(row.accountId, 'synthetic-owner');
    assert.ok(row.expiresAt instanceof Date && row.createdAt instanceof Date);
    assert.ok(issued.refreshExpiresIn > 0 && issued.refreshExpiresIn <= 604800);
    const stored = JSON.stringify(row);
    assert.ok(!privateValues.some(value => stored.includes(value)), 'Session DB must not contain private response values');
    const indexes = await sessions.indexes();
    assert.equal(indexes.find(index => index.name === 'refresh_session_expiry')?.expireAfterSeconds, 0);
    await assert.rejects(sessions.updateOne({ _id: row._id }, { $set: { refreshToken: 'synthetic-raw-token' } }),
      (error: any) => error.code === 121);
    await assert.rejects(sessions.updateOne({ _id: row._id }, { $set: { currentHash: 'invalid' } }),
      (error: any) => error.code === 121);
  });

  await t.test('rotation survives application/driver reload, preserves expiry and updates account role', async () => {
    const first = await login();
    const original = await sessions.findOne({ _id: first.sessionId as any });
    const second = await refresh(first.refreshToken);
    assert.ok(first.refreshToken !== second.refreshToken);
    assert.equal(first.sessionId, second.sessionId);
    let row = await sessions.findOne({ _id: first.sessionId as any });
    assert.ok(row?.currentHash === digest(second.refreshToken));
    assert.deepEqual(row?.usedHashes, [digest(first.refreshToken)]);
    assert.equal(row?.expiresAt.getTime(), original?.expiresAt.getTime());
    await app!.close();
    app = await start();
    await db.collection('accounts').updateOne({ id: 'synthetic-owner' }, { $set: { role: 'club_admin' } });
    const third = await refresh(second.refreshToken);
    assert.equal((decode(third.accessToken) as any).role, 'club_admin');
    await refused(first.refreshToken);
    await refused(third.refreshToken);
    row = await sessions.findOne({ _id: first.sessionId as any });
    assert.ok(row?.revokedAt instanceof Date);
    // Revocation stops refresh; the unchanged WEB-15 access JWT remains valid until expiry.
    await request(app!.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${third.accessToken}`).expect(200);
    const independent = await login();
    await refresh(independent.refreshToken);
  });

  await t.test('forged secrets cannot revoke a known session; expiry and rotation cap fail closed', async () => {
    const issued = await login();
    const forged = `${issued.sessionId}.${'a'.repeat(43)}`;
    await refused(forged);
    await post('logout', { refreshToken: forged }).expect(204);
    const next = await refresh(issued.refreshToken);
    await sessions.updateOne({ _id: issued.sessionId as any }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await refused(next.refreshToken);
    const capped = await login();
    await sessions.updateOne({ _id: capped.sessionId as any }, { $set: { rotations: 1000 } });
    await refused(capped.refreshToken);
    assert.ok((await sessions.findOne({ _id: capped.sessionId as any }))?.revokedAt instanceof Date);
  });

  await t.test('a transient account read failure leaves the refresh token retryable without changing its family', async context => {
    const issued = await login();
    const original = await sessions.findOne({ _id: issued.sessionId as any });
    const lookup = context.mock.method(app!.get(AccountRepository), 'findById', async () => {
      throw authUnavailable();
    }, { times: 1 });
    const failed = await post('refresh', { refreshToken: issued.refreshToken })
      .expect(503).expect('Cache-Control', 'no-store');
    assert.deepEqual(failed.body, {
      statusCode: 503, code: 'AUTH_UNAVAILABLE', message: 'Sign-in is temporarily unavailable. Try again.',
    });
    assert.equal(lookup.mock.callCount(), 1);
    assert.deepEqual(await sessions.findOne({ _id: issued.sessionId as any }), original);
    const recovered = await refresh(issued.refreshToken);
    const row = await sessions.findOne({ _id: issued.sessionId as any });
    assert.equal(row?.rotations, 1);
    assert.equal(row?.revokedAt, null);
    assert.deepEqual(row?.usedHashes, [digest(issued.refreshToken)]);
    assert.ok(row?.currentHash === digest(recovered.refreshToken));
    await refresh(recovered.refreshToken);
  });

  await t.test('logout accepts current/used tokens, is idempotent and affects only that family', async () => {
    const first = await login();
    const next = await refresh(first.refreshToken);
    const other = await login();
    for (let i = 0; i < 2; i++) {
      await post('logout', { refreshToken: first.refreshToken }).expect(204).expect('Cache-Control', 'no-store');
    }
    await app!.close();
    app = await start();
    await refused(next.refreshToken);
    await refresh(other.refreshToken);
    const current = await login();
    await post('logout', { refreshToken: current.refreshToken }).expect(204);
    await refused(current.refreshToken);
  });

  await t.test('revoke checks bearer identity and account ownership without revealing other sessions', async () => {
    const owner = await login();
    const other = await login('synthetic-other');
    await post('revoke', { sessionId: owner.sessionId }).expect(401);
    await post('revoke', { sessionId: owner.sessionId }).set('Authorization', `Bearer ${other.accessToken}`).expect(204);
    const next = await refresh(owner.refreshToken);
    for (const sessionId of [owner.sessionId, owner.sessionId, randomUUID()]) {
      await post('revoke', { sessionId }).set('Authorization', `Bearer ${owner.accessToken}`)
        .expect(204).expect('Cache-Control', 'no-store');
    }
    await refused(next.refreshToken);
    await refresh(other.refreshToken);
  });

  await t.test('simultaneous refreshes have one CAS winner and reuse revokes all descendants', async () => {
    for (let run = 0; run < 5; run++) {
      const issued = await login();
      const results = await Promise.all(Array.from({ length: 5 }, () => post('refresh', { refreshToken: issued.refreshToken })));
      assert.equal(results.filter(result => result.status === 200).length, 1);
      assert.equal(results.filter(result => result.status === 401).length, 4);
      const winner = remember(results.find(result => result.status === 200)!.body);
      const row = await sessions.findOne({ _id: issued.sessionId as any });
      assert.equal(row?.rotations, 1);
      assert.ok(row?.revokedAt instanceof Date);
      await refused(winner.refreshToken);
    }
  });

  await t.test('logout/revoke racing refresh cannot resurrect the family', async () => {
    for (const action of ['logout', 'revoke']) {
      const issued = await login();
      const termination = action === 'logout' ? post('logout', { refreshToken: issued.refreshToken })
        : post('revoke', { sessionId: issued.sessionId }).set('Authorization', `Bearer ${issued.accessToken}`);
      const [rotated, ended] = await Promise.all([post('refresh', { refreshToken: issued.refreshToken }), termination]);
      assert.equal(ended.status, 204);
      assert.ok([200, 401].includes(rotated.status));
      if (rotated.status === 200) await refused(remember(rotated.body).refreshToken);
      assert.ok((await sessions.findOne({ _id: issued.sessionId as any }))?.revokedAt instanceof Date);
    }
  });

  await t.test('logout/revoke during account lookup are rechecked before the rotation write', async context => {
    for (const action of ['logout', 'revoke']) {
      const issued = await login();
      const accounts = app!.get(AccountRepository);
      const originalLookup = accounts.findById.bind(accounts);
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const resumed = new Promise<void>(resolve => { release = resolve; });
      const lookup = context.mock.method(accounts, 'findById', async (id: string) => {
        const account = await originalLookup(id);
        enter();
        await resumed;
        return account;
      }, { times: 1 });
      const pending = post('refresh', { refreshToken: issued.refreshToken }).then(result => result);
      try {
        await Promise.race([entered, pending.then(() => { throw new Error('Refresh bypassed the account lookup pause'); })]);
        const termination = action === 'logout' ? post('logout', { refreshToken: issued.refreshToken })
          : post('revoke', { sessionId: issued.sessionId }).set('Authorization', `Bearer ${issued.accessToken}`);
        await termination.expect(204);
      } finally {
        release();
        lookup.mock.restore();
      }
      assert.equal((await pending).status, 401);
      const row = await sessions.findOne({ _id: issued.sessionId as any });
      assert.equal(row?.rotations, 0);
      assert.ok(row?.revokedAt instanceof Date);
    }
  });

  await t.test('deleted accounts cannot refresh and database failures stay safe and retryable', async () => {
    const issued = await login('synthetic-other');
    await db.collection('accounts').deleteOne({ id: 'synthetic-other' });
    await refused(issued.refreshToken);
    const deleted = await sessions.findOne({ _id: issued.sessionId as any });
    assert.ok(deleted?.revokedAt instanceof Date);
    assert.equal(deleted?.rotations, 0);
    const owner = await login();
    await app!.get(DatabaseClientService).onModuleDestroy();
    for (const route of ['refresh', 'logout', 'revoke']) {
      const call = post(route, route === 'revoke' ? { sessionId: owner.sessionId } : { refreshToken: owner.refreshToken });
      if (route === 'revoke') call.set('Authorization', `Bearer ${owner.accessToken}`);
      const result = await call.expect(503).expect('Cache-Control', 'no-store');
      assert.equal(result.body.code, 'AUTH_UNAVAILABLE');
    }
    assert.ok(!privateValues.some(value => logs.join('\n').includes(value)), 'Auth logs must omit credentials and tokens');
    assert.doesNotMatch(logs.join('\n'), /Bearer ey|scrypt\$/);
  });
});
