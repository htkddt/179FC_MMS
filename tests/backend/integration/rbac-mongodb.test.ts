import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { Controller, Get, Injectable, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Request } from 'express';
import { MongoClient } from 'mongodb';
import request from 'supertest';
import { AppModule } from '../../../backend/src/app.module';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { ACCOUNT_ROLES } from '../../../backend/src/auth/account-role';
import { AccountRepository } from '../../../backend/src/auth/account.repository';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { OwnedBy, OwnershipResolver, Roles } from '../../../backend/src/auth/access-policy';
import { DatabaseConfigService } from '../../../backend/src/database/database-config.module';
import { DatabaseClientService } from '../../../backend/src/database/database-client.service';
import { DatabaseModule } from '../../../backend/src/database/database.module';
import { authTestConfig } from '../fixtures/auth-config';

let writes = 0;
@Injectable()
class StoredOwner extends OwnershipResolver {
  constructor(private readonly database: DatabaseClientService) { super(); }
  async resolve(req: Request): Promise<string | null> {
    const resource = await this.database.getDatabase().collection('synthetic_resources').findOne({ id: req.params.id });
    return resource?.ownerAccountId ?? null;
  }
}
@Controller('synthetic-rbac')
class StoredPolicyController {
  @Get('club_admin') @Roles('club_admin') admin() { return { ok: true }; }
  @Get('coach') @Roles('coach') coach() { return { ok: true }; }
  @Get('media') @Roles('media') media() { return { ok: true }; }
  @Get('member') @Roles('member') member() { return { ok: true }; }
  @Post('unclassified') unclassified() { writes++; }
  @Post('resource/:id') @Roles(...ACCOUNT_ROLES) @OwnedBy('account', StoredOwner)
  mutate() { writes++; return { ok: true }; }
}

test('four persisted roles enforce JWT, policies, ownership and role changes through real MongoDB', { timeout: 45000 }, async context => {
  const uri = process.env.DATABASE_TEST_URI ?? 'mongodb://127.0.0.1:27017';
  assert.match(uri, /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/);
  const name = `179fc_rbac_manual_${randomUUID().replaceAll('-', '')}_local`;
  const cleanup = new MongoClient(uri, { serverSelectionTimeoutMS: 2000, socketTimeoutMS: 5000 });
  context.after(async () => {
    try { await cleanup.connect(); await cleanup.db(name).dropDatabase(); }
    finally { await cleanup.close(); }
  });
  const scripts = resolve(__dirname, '../../../scripts/database');
  const password = `Synthetic private ${randomUUID()}`;
  // Only synthetic password material enters the private child environment, never argv or logs.
  await promisify(execFile)('python', ['-c',
    'import importlib.util, os, sys; sys.path.insert(0, sys.argv[1]); import database_seed as s; spec=importlib.util.spec_from_file_location("rbac", sys.argv[1]+"/provision-rbac-local.py"); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); m.provision(sys.argv[2], sys.argv[3], {r:os.environ["RBAC_SYNTHETIC_PASSWORD"] for r in s.ACCOUNT_ROLES})',
    scripts, uri, name,
  ], { timeout: 20000, env: { ...process.env, RBAC_SYNTHETIC_PASSWORD: password } });
  const module = await Test.createTestingModule({ imports: [AppModule, DatabaseModule], controllers: [StoredPolicyController], providers: [StoredOwner] })
    .overrideProvider(DatabaseConfigService).useValue({ enabled: true, uri, name, connectTimeoutMs: 2000 })
    .overrideProvider(AccessTokenService).useValue(new AccessTokenService(authTestConfig({ JWT_SECRET: `synthetic-rbac-database-${randomUUID()}` })))
    .compile();
  const app = module.createNestApplication({ logger: false });
  configureHttpApplication(app);
  try {
    await app.init();
    const db = app.get(DatabaseClientService).getDatabase();
    const headers = new Map<string, string>();
    const refreshTokens = new Map<string, string>();
    const sessionIds = new Map<string, string>();
    for (const role of ACCOUNT_ROLES) {
      const login = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier: `rbac-${role}@example.invalid`, password }).expect(200);
      headers.set(role, `Bearer ${login.body.accessToken}`);
      refreshTokens.set(role, login.body.refreshToken);
      sessionIds.set(role, login.body.sessionId);
      const me = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', headers.get(role)!).expect(200);
      assert.deepEqual(me.body, { id: `account-rbac-${role}`, role, memberId: `rbac-${role}` });
      const before = writes;
      await request(app.getHttpServer()).post('/synthetic-rbac/unclassified').set('Authorization', headers.get(role)!).expect(403);
      assert.equal(writes, before);
    }
    // WEB-16 lifecycle remains available with the global access guard for every role.
    for (const [index, role] of ACCOUNT_ROLES.entries()) {
      const first = await request(app.getHttpServer()).post('/v1/auth/refresh')
        .set('Authorization', 'Bearer expired-or-malformed')
        .send({ refreshToken: refreshTokens.get(role) }).expect(200).expect('Cache-Control', 'no-store');
      assert.equal(first.body.sessionId, sessionIds.get(role));
      const otherRole = ACCOUNT_ROLES[(index + 1) % ACCOUNT_ROLES.length];
      await request(app.getHttpServer()).post('/v1/auth/revoke')
        .set('Authorization', headers.get(otherRole)!).send({ sessionId: first.body.sessionId }).expect(204);
      // A different account, including Admin, cannot revoke this family.
      const second = await request(app.getHttpServer()).post('/v1/auth/refresh')
        .send({ refreshToken: first.body.refreshToken }).expect(200);
      await request(app.getHttpServer()).post('/v1/auth/revoke')
        .send({ sessionId: second.body.sessionId }).expect(401);
      const principalLookups = context.mock.method(app.get(AccountRepository), 'findById');
      await request(app.getHttpServer()).post('/v1/auth/revoke?role=club_admin&accountId=other')
        .set('Authorization', headers.get(role)!).send({ sessionId: second.body.sessionId }).expect(204);
      assert.equal(principalLookups.mock.callCount(), 1);
      principalLookups.mock.restore();
      await request(app.getHttpServer()).post('/v1/auth/refresh')
        .send({ refreshToken: second.body.refreshToken }).expect(401);
      const anotherLogin = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier: `rbac-${role}@example.invalid`, password }).expect(200);
      await request(app.getHttpServer()).post('/v1/auth/logout').set('Authorization', 'Bearer malformed')
        .send({ refreshToken: anotherLogin.body.refreshToken }).expect(204).expect('Cache-Control', 'no-store');
      await request(app.getHttpServer()).post('/v1/auth/refresh')
        .send({ refreshToken: anotherLogin.body.refreshToken }).expect(401);
    }
    for (const required of ACCOUNT_ROLES) for (const role of [undefined, ...ACCOUNT_ROLES]) {
      const call = request(app.getHttpServer()).get(`/synthetic-rbac/${required}?role=${required}`)
        .set('X-Role', required);
      if (role) call.set('Authorization', headers.get(role)!);
      await call.expect(!role ? 401 : role === required ? 200 : 403).expect('Cache-Control', 'no-store');
    }
    await db.collection('synthetic_resources').insertOne({ id: 'owned', ownerAccountId: 'account-rbac-member' });
    for (const role of ACCOUNT_ROLES) {
      const before = writes;
      await request(app.getHttpServer()).post('/synthetic-rbac/resource/owned').set('Authorization', headers.get(role)!)
        .send({ ownerId: `account-rbac-${role}`, role: 'club_admin' }).expect(role === 'member' ? 201 : 403);
      assert.equal(writes - before, role === 'member' ? 1 : 0);
    }
    // Job title/team changes never alter account role.
    await db.collection('members').updateOne({ id: 'rbac-member' }, { $set: { role: 'Club Admin', team: 'Management' } });
    await request(app.getHttpServer()).get('/synthetic-rbac/club_admin').set('Authorization', headers.get('member')!).expect(403);
    // Current persisted role wins over the still-valid old admin claim.
    await db.collection('accounts').updateOne({ id: 'account-rbac-club_admin' }, { $set: { role: 'coach' } });
    await request(app.getHttpServer()).get('/synthetic-rbac/club_admin').set('Authorization', headers.get('club_admin')!).expect(403);
    await request(app.getHttpServer()).get('/synthetic-rbac/coach').set('Authorization', headers.get('club_admin')!).expect(200);
    await assert.rejects(db.collection('accounts').updateOne({ id: 'account-rbac-member' }, { $set: { role: 'owner' } }), (error: any) => error.code === 121);
    await db.collection('accounts').updateOne({ id: 'account-rbac-member' }, { $set: { role: 'owner' } }, { bypassDocumentValidation: true });
    await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', headers.get('member')!).expect(401);
    await db.collection('accounts').deleteOne({ id: 'account-rbac-media' });
    await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', headers.get('media')!).expect(401);
    await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `${headers.get('coach')}x`).expect(401);
    await app.get(DatabaseClientService).onModuleDestroy();
    const unavailable = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', headers.get('coach')!).expect(503);
    assert.equal(unavailable.body.code, 'AUTH_UNAVAILABLE');
  } finally { await app.close(); }
});
