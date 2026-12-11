import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { authTestConfig } from '../fixtures/auth-config';
import { Test } from '@nestjs/testing';
import { MongoClient } from 'mongodb';
import request from 'supertest';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { AuthModule } from '../../../backend/src/auth/auth.module';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { DatabaseConfigService } from '../../../backend/src/database/database-config.module';
import { DatabaseClientService } from '../../../backend/src/database/database-client.service';
import { hashPassword } from '../../../backend/src/auth/password';

test('sign-in and current-account use real local MongoDB with schema, unique identifiers and safe failures', { timeout: 30000 }, async (context) => {
  const uri = process.env.DATABASE_TEST_URI ?? 'mongodb://127.0.0.1:27017';
  assert.match(uri, /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/,
    'Auth database tests require credential-free loopback MongoDB');
  const name = `179fc_auth_test_${randomUUID().replaceAll('-', '')}_local`;
  // Register before initialization so failures cannot strand the fixture database.
  context.after(async () => {
    const cleanup = new MongoClient(uri, { serverSelectionTimeoutMS: 2000, socketTimeoutMS: 5000 });
    try {
      await cleanup.connect();
      await cleanup.db(name).dropDatabase();
    } finally {
      await cleanup.close();
    }
  });
  const scripts = resolve(__dirname, '../../../scripts/database');
  await promisify(execFile)('python', ['-c',
    'import sys; sys.path.insert(0, sys.argv[1]); import database_seed as s; s.seed_database(sys.argv[2], sys.argv[3], initialize_only=True)',
    scripts, uri, name,
  ], { timeout: 15000 });
  const module = await Test.createTestingModule({ imports: [AuthModule] })
    .overrideProvider(DatabaseConfigService).useValue({ enabled: true, uri, name, connectTimeoutMs: 2000 })
    .overrideProvider(AccessTokenService).useValue(new AccessTokenService(authTestConfig({
      JWT_SECRET: 'synthetic-database-signing-key-do-not-use-in-production',
    }))).compile();
  const app = module.createNestApplication({ logger: false });
  configureHttpApplication(app);
  const database = app.get(DatabaseClientService);
  try {
    await app.init();
    const db = database.getDatabase();
    const password = '  Synthetic database password  ';
    await db.collection('teams').insertOne({ id: 'synthetic-team', name: 'Synthetic' });
    await db.collection('members').insertOne({ id: 'synthetic-member', name: 'Synthetic', role: 'Player', team: 'Synthetic', teamId: 'synthetic-team' });
    await db.collection('accounts').insertOne({
      id: 'synthetic-account', role: 'member', memberId: 'synthetic-member',
      loginIdentifiers: ['synthetic-user', 'synthetic@example.invalid'], passwordHash: await hashPassword(password),
      internalNote: 'synthetic-private-field-must-not-be-returned',
    });
    await assert.rejects(db.collection('accounts').insertOne({
      id: 'synthetic-other', role: 'member', memberId: 'synthetic-other-member',
      loginIdentifiers: ['synthetic@example.invalid'],
    }), (error: any) => error.code === 11000);
    for (const loginIdentifiers of [['MixedCase'], ['duplicate', 'duplicate'], [], ['has spaces']]) {
      await assert.rejects(db.collection('accounts').insertOne({
        id: 'invalid', role: 'member', memberId: 'invalid', loginIdentifiers,
      }), (error: any) => error.code === 121);
    }
    for (const identifier of [' SYNTHETIC-USER ', 'SYNTHETIC@EXAMPLE.INVALID']) {
      const result = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier, password }).expect(200);
      const me = await request(app.getHttpServer()).get('/v1/auth/me')
        .set('Authorization', `Bearer ${result.body.accessToken}`).expect(200);
      assert.deepEqual(me.body, { id: 'synthetic-account', role: 'member', memberId: 'synthetic-member' });
    }
    const login = await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'synthetic-user', password }).expect(200);
    await db.collection('accounts').deleteOne({ id: 'synthetic-account' });
    await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`).expect(401);
    // Accounts predating credentials are valid schema but cannot authenticate.
    await db.collection('accounts').insertOne({ id: 'legacy', memberId: 'legacy-member', role: 'member', loginIdentifiers: ['legacy-user'] });
    const bad = await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'legacy-user', password }).expect(401);
    assert.equal(bad.body.code, 'INVALID_CREDENTIALS');
    // Emulate pre-index legacy collisions only inside this disposable UUID database.
    await db.collection('accounts').dropIndex('account_login_identifier_unique');
    await db.collection('accounts').insertOne({ id: 'ambiguous', memberId: 'ambiguous-member', role: 'member', loginIdentifiers: ['legacy-user'] });
    await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'legacy-user', password }).expect(401);
    // Explicitly close the local driver to exercise production outage mapping.
    await db.dropDatabase();
    await database.onModuleDestroy();
    const unavailable = await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'synthetic-user', password }).expect(503);
    assert.equal(unavailable.body.code, 'AUTH_UNAVAILABLE');
  } finally {
    try { await database.getDatabase().dropDatabase(); } catch { /* Driver may already be closed. */ }
    await app.close();
  }
});
