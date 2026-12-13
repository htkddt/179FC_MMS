import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { AuthModule } from '../../../backend/src/auth/auth.module';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { RefreshSessionRepository } from '../../../backend/src/auth/refresh-session.repository';
import { AccountRepository } from '../../../backend/src/auth/account.repository';
import { authTestConfig } from '../fixtures/auth-config';

test('refresh/logout/revoke reject invalid payloads before persistence and sanitize parser/errors', async () => {
  let calls = 0;
  const fail = () => { calls++; throw new Error('synthetic-private-driver-detail'); };
  const account = { id: 'synthetic-account', memberId: 'synthetic-member', role: 'member' as const };
  const tokens = new AccessTokenService(authTestConfig({ JWT_SECRET: randomUUID() + randomUUID() }));
  const module = await Test.createTestingModule({ imports: [AuthModule] })
    .overrideProvider(AccessTokenService).useValue(tokens)
    .overrideProvider(AccountRepository).useValue({ findById: async () => account })
    .overrideProvider(RefreshSessionRepository).useValue({ findAccountId: fail, rotate: fail, logout: fail, revoke: fail })
    .compile();
  const app = module.createNestApplication({ logger: false });
  configureHttpApplication(app);
  try {
    await app.init();
    const token = `${randomUUID()}.${'a'.repeat(43)}`;
    for (const route of ['refresh', 'logout', 'revoke']) {
      const valid = route === 'revoke' ? { sessionId: randomUUID() } : { refreshToken: token };
      const key = route === 'revoke' ? 'sessionId' : 'refreshToken';
      for (const payload of [{}, [], { [key]: null }, { [key]: 123 }, { [key]: {} }, { [key]: [] },
        { [key]: 'bad' }, { ...valid, privateField: true }, { [key]: `${valid[key as keyof typeof valid]}\n` }]) {
        const call = request(app.getHttpServer()).post(`/v1/auth/${route}`).send(payload);
        if (route === 'revoke') call.set('Authorization', `Bearer ${tokens.issue(account)}`);
        const result = await call.expect(400).expect('Cache-Control', 'no-store');
        assert.equal(result.body.code, 'VALIDATION_ERROR');
        assert.deepEqual(Object.keys(result.body).sort(), ['code', 'message', 'statusCode']);
      }
      await request(app.getHttpServer()).post(`/v1/auth/${route}`).set('Content-Type', 'application/json')
        .send('{"private":"synthetic-parser-detail",broken}').expect(400).expect('Cache-Control', 'no-store');
      await request(app.getHttpServer()).post(`/v1/auth/${route}`).send({ [key]: 'x'.repeat(110000) })
        .expect(413).expect('Cache-Control', 'no-store');
    }
    assert.equal(calls, 0);
    await request(app.getHttpServer()).post('/v1/auth/revoke').send({ sessionId: randomUUID() })
      .expect(401).expect('Cache-Control', 'no-store');
    assert.equal(calls, 0);
    const failed = await request(app.getHttpServer()).post('/v1/auth/refresh').send({ refreshToken: token })
      .expect(500).expect('Cache-Control', 'no-store');
    assert.deepEqual(failed.body, { statusCode: 500, code: 'INTERNAL_ERROR', message: 'An unexpected error occurred. Try again.' });
    const unavailableModule = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(AccessTokenService).useValue(new AccessTokenService(authTestConfig({ JWT_SECRET: randomUUID() + randomUUID() })))
      .compile();
    const unavailableApp = unavailableModule.createNestApplication({ logger: false });
    configureHttpApplication(unavailableApp);
    try {
      await unavailableApp.init();
      for (const route of ['refresh', 'logout']) {
        const result = await request(unavailableApp.getHttpServer()).post(`/v1/auth/${route}`).send({ refreshToken: token })
          .expect(503).expect('Cache-Control', 'no-store');
        assert.equal(result.body.code, 'AUTH_UNAVAILABLE');
      }
    } finally { await unavailableApp.close(); }
  } finally { await app.close(); }
});
