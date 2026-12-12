import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Controller, Get, Injectable, INestApplication, Post, SetMetadata } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Request } from 'express';
import { AppModule } from '../../../backend/src/app.module';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { ACCOUNT_ROLES, AccountRole } from '../../../backend/src/auth/account-role';
import { AccountRepository, CurrentAccount } from '../../../backend/src/auth/account.repository';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { ACCESS_POLICY, Authenticated, OwnedBy, OwnershipResolver, Principal, Public, Roles } from '../../../backend/src/auth/access-policy';
import { authUnavailable, forbidden } from '../../../backend/src/auth/auth.errors';
import { authTestConfig } from '../fixtures/auth-config';

let executions = 0;
let resolutions = 0;
@Injectable()
class ResourceOwner extends OwnershipResolver {
  async resolve(req: Request): Promise<string | null> {
    resolutions++;
    // A synthetic server repository, never an owner supplied by the client.
    const resources: Record<string, string | null> = { account: 'account-member', member: 'member-member', other: 'other', missing: null };
    if (req.params.id === 'outage') throw authUnavailable();
    if (req.params.id === 'error') throw new Error('private-resolver-details');
    return resources[req.params.id] ?? null;
  }
}
class UnregisteredOwner extends ResourceOwner {}

@Controller('rbac')
@Roles('club_admin')
class PolicyController {
  @Get('inherited') inherited() { executions++; return { ok: true }; }
  @Get('me') @Authenticated() me(@Principal() account: CurrentAccount) { executions++; return account; }
  @Get('public') @Public() publicRoute() { return { ok: true }; }
  @Get('admin') @Roles('club_admin') admin() { executions++; return { ok: true }; }
  @Get('coach') @Roles('coach') coach() { executions++; return { ok: true }; }
  @Get('media') @Roles('media') media() { executions++; return { ok: true }; }
  @Get('member') @Roles('member') member() { executions++; return { ok: true }; }
  @Get('or') @Roles('club_admin', 'coach') or() { executions++; return { ok: true }; }
  @Post('account/:id') @Roles(...ACCOUNT_ROLES) @OwnedBy('account', ResourceOwner)
  account() { executions++; return { ok: true }; }
  @Post('member/:id') @Roles(...ACCOUNT_ROLES) @OwnedBy('member', ResourceOwner)
  ownedMember() { executions++; return { ok: true }; }
  @Post('restricted/:id') @Roles('coach') @OwnedBy('account', ResourceOwner)
  restricted() { executions++; return { ok: true }; }
  @Get('missing-resolver/:id') @Roles(...ACCOUNT_ROLES) @OwnedBy('account', UnregisteredOwner)
  missingResolver() { executions++; return { ok: true }; }
  @Get('empty') @Roles() empty() { executions++; }
  @Get('conflict') @Public() @Authenticated() conflict() { executions++; }
  @Get('duplicate') @Roles('member') @Roles('club_admin') duplicate() { executions++; }
  @Get('owner-only') @OwnedBy('account', ResourceOwner) ownerOnly() { executions++; }
  @Get('invalid-role') @SetMetadata(ACCESS_POLICY, [{ kind: 'roles', roles: ['admin'] }]) invalidRole() { executions++; }
  @Get('invalid') @SetMetadata(ACCESS_POLICY, {}) invalid() { executions++; }
  @Get('undefined') @SetMetadata(ACCESS_POLICY, undefined) undefinedPolicy() { executions++; }
  @Get('null') @SetMetadata(ACCESS_POLICY, null) nullPolicy() { executions++; }
  @Get('empty-metadata') @SetMetadata(ACCESS_POLICY, []) emptyMetadata() { executions++; }
  @Get('invalid-owner') @SetMetadata(ACCESS_POLICY, [{ kind: 'roles', roles: ['member'] }, { kind: 'ownership', namespace: 'email', resolver: ResourceOwner }]) invalidOwner() { executions++; }
  @Get('forbidden') @Authenticated() forbidden() { throw forbidden(); }
}

@Controller('unclassified')
class FutureController {
  @Post() mutate() { executions++; return { ok: true }; }
}
@Controller('v1/auth/policy')
class AuthPolicyController {
  @Get() @Roles('coach') check() { executions++; }
}
@Controller('override')
@Roles(...ACCOUNT_ROLES) @OwnedBy('account', ResourceOwner)
class OverrideController {
  @Get() @Authenticated() check() { executions++; return { ok: true }; }
}

describe('global RBAC through the real app module', () => {
  for (const prefix of ['', 'api']) describe(prefix || 'local', () => {
    let app: INestApplication;
    let accounts: Map<string, CurrentAccount>;
    let lookups = 0;
    const tokens = new AccessTokenService(authTestConfig({ JWT_SECRET: 'synthetic-rbac-signing-key-never-use-in-production' }));
    const path = (url: string) => `${prefix ? '/api' : ''}${url}`;
    const principal = (role: AccountRole) => ({ id: `account-${role}`, role, memberId: `member-${role}` });
    const header = (role: AccountRole) => `Bearer ${tokens.issue(principal(role))}`;
    before(async () => {
      accounts = new Map(ACCOUNT_ROLES.map(role => [principal(role).id, principal(role)]));
      const module = await Test.createTestingModule({ imports: [AppModule],
        controllers: [PolicyController, FutureController, AuthPolicyController, OverrideController], providers: [ResourceOwner],
      }).overrideProvider(AccountRepository).useValue({ findById: async (id: string) => { lookups++; return accounts.get(id) ?? null; } })
        .overrideProvider(AccessTokenService).useValue(tokens).compile();
      app = module.createNestApplication({ logger: false });
      if (prefix) app.setGlobalPrefix(prefix);
      configureHttpApplication(app);
      await app.init();
    });
    after(async () => { await app?.close(); });

    it('keeps public health, readiness, unknown URLs and CORS available without auth lookup', async () => {
      const count = lookups;
      for (const url of ['/health', '/rbac/public']) {
        await request(app.getHttpServer()).get(path(url)).set('Authorization', 'Bearer malformed').expect(200);
      }
      await request(app.getHttpServer()).get(path('/health/ready')).expect(503);
      await request(app.getHttpServer()).get(path('/unknown')).expect(404);
      await request(app.getHttpServer()).options(path('/rbac/me')).set('Origin', 'https://example.invalid')
        .set('Access-Control-Request-Method', 'GET').expect(204);
      assert.equal(lookups, count);
    });
    it('executes the complete four-role matrix without implicit admin bypass', async () => {
      const matrix: [string, readonly AccountRole[]][] = [
        ['me', ACCOUNT_ROLES], ['admin', ['club_admin']], ['coach', ['coach']], ['media', ['media']],
        ['member', ['member']], ['or', ['club_admin', 'coach']], ['inherited', ['club_admin']],
        ...['empty', 'conflict', 'duplicate', 'owner-only', 'invalid', 'invalid-role', 'invalid-owner', 'undefined', 'null', 'empty-metadata'].map(url => [url, []] as [string, AccountRole[]]),
      ];
      for (const [url, allowed] of matrix) for (const role of [undefined, ...ACCOUNT_ROLES]) {
        const before = executions;
        const call = request(app.getHttpServer()).get(path(`/rbac/${url}`));
        if (role) call.set('Authorization', header(role));
        const expected = !role ? 401 : allowed.includes(role) ? 200 : 403;
        const result = await call.expect(expected).expect('Cache-Control', 'no-store');
        assert.equal(executions - before, expected === 200 ? 1 : 0, `${url}/${role}`);
        if (expected === 403) assert.deepEqual(result.body, { statusCode: 403, code: 'FORBIDDEN', message: 'You do not have permission to perform this action.' });
      }
      for (const role of [undefined, ...ACCOUNT_ROLES]) {
        const before = executions;
        const call = request(app.getHttpServer()).post(path('/unclassified')).send({ role: 'club_admin' });
        if (role) call.set('Authorization', header(role));
        await call.expect(role ? 403 : 401).expect('Cache-Control', 'no-store');
        assert.equal(executions, before);
      }
    });
    it('uses current server principals once, ignores role/profile spoofing and rejects forged JWTs', async () => {
      const count = lookups;
      const result = await request(app.getHttpServer()).get(path('/v1/auth/me?role=club_admin&memberId=other'))
        .set('Authorization', header('member')).set('X-Role', 'club_admin').set('X-User', '{"role":"club_admin"}').expect(200);
      assert.deepEqual(result.body, principal('member'));
      assert.equal(lookups - count, 1);
      const stale = header('club_admin');
      accounts.set('account-club_admin', { ...principal('club_admin'), role: 'media' });
      await request(app.getHttpServer()).get(path('/rbac/admin')).set('Authorization', stale).expect(403);
      await request(app.getHttpServer()).get(path('/rbac/media')).set('Authorization', stale).expect(200);
      accounts.delete('account-club_admin');
      await request(app.getHttpServer()).get(path('/rbac/me')).set('Authorization', stale).expect(401);
      accounts.set('account-club_admin', { ...principal('club_admin'), role: 'owner' as AccountRole });
      await request(app.getHttpServer()).get(path('/rbac/me')).set('Authorization', stale).expect(401);
      accounts.set('account-club_admin', principal('club_admin'));
      await request(app.getHttpServer()).get(path('/rbac/admin')).set('Authorization', `${header('member')}x`).expect(401);
    });
    it('requires role AND trusted ownership in the correct namespace before mutation', async () => {
      for (const role of ACCOUNT_ROLES) for (const namespace of ['account', 'member']) {
        for (const id of ['account', 'member', 'other', 'missing']) {
          const before = executions;
          const expected = role === 'member' && namespace === id ? 201 : 403;
          await request(app.getHttpServer()).post(path(`/rbac/${namespace}/${id}?ownerId=account-${role}`))
            .set('Authorization', header(role)).set('X-Owner-Id', `account-${role}`)
            .send({ ownerId: `account-${role}`, memberId: `member-${role}`, role: 'club_admin', user: principal('club_admin') }).expect(expected);
          assert.equal(executions - before, expected === 201 ? 1 : 0);
        }
      }
      const resolved = resolutions;
      await request(app.getHttpServer()).post(path('/rbac/restricted/account')).set('Authorization', header('member')).expect(403);
      assert.equal(resolutions, resolved);
      await request(app.getHttpServer()).get(path('/rbac/missing-resolver/account')).set('Authorization', header('member')).expect(403);
      await request(app.getHttpServer()).get(path('/override')).set('Authorization', header('member')).expect(200);
      assert.equal(resolutions, resolved);
      for (const [id, status, code] of [['outage', 503, 'AUTH_UNAVAILABLE'], ['error', 500, 'INTERNAL_ERROR']] as const) {
        const response = await request(app.getHttpServer()).post(path(`/rbac/account/${id}`))
          .set('Authorization', header('member')).expect(status).expect('Cache-Control', 'no-store');
        assert.equal(response.body.code, code);
        assert.doesNotMatch(JSON.stringify(response.body), /private-resolver|stack|ownerAccount/);
      }
      for (const url of ['/rbac/forbidden', '/v1/auth/policy']) {
        const response = await request(app.getHttpServer()).get(path(url)).set('Authorization', header('member')).expect(403);
        assert.equal(response.body.code, 'FORBIDDEN');
      }
    });
  });
});
