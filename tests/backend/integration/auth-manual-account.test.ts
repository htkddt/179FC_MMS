import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { Test } from '@nestjs/testing';
import { MongoClient } from 'mongodb';
import request from 'supertest';
import { configureHttpApplication } from '../../../backend/src/app.config';
import { AuthModule } from '../../../backend/src/auth/auth.module';
import { AccessTokenService } from '../../../backend/src/auth/access-token.service';
import { DatabaseConfigService } from '../../../backend/src/database/database-config.module';
import { authTestConfig } from '../fixtures/auth-config';

test('manually provisioned synthetic local account signs in and returns the expected public identity', { timeout: 30000 }, async context => {
  const uri = process.env.DATABASE_TEST_URI ?? 'mongodb://127.0.0.1:27017';
  assert.match(uri, /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/);
  const name = `179fc_jwt_manual_${randomUUID().replaceAll('-', '')}_local`;
  context.after(async () => {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2000, socketTimeoutMS: 5000 });
    try { await client.db(name).dropDatabase(); } finally { await client.close(); }
  });
  const password = `  Synthetic \u00e9 ${randomUUID()}  `;
  const scripts = resolve(__dirname, '../../../scripts/database');
  await promisify(execFile)('python', ['-c',
    'import sys, os, importlib.util; from pathlib import Path; sys.path.insert(0, sys.argv[1]); ' +
    's=importlib.util.spec_from_file_location("manual", Path(sys.argv[1])/"provision-jwt-local.py"); ' +
    'm=importlib.util.module_from_spec(s); s.loader.exec_module(m); ' +
    'm.provision(sys.argv[2], sys.argv[3], os.environ["SYNTHETIC_MANUAL_PASSWORD"])',
    scripts, uri, name,
  ], { timeout: 15000, env: { ...process.env, SYNTHETIC_MANUAL_PASSWORD: password } });
  const module = await Test.createTestingModule({ imports: [AuthModule] })
    .overrideProvider(DatabaseConfigService).useValue({ enabled: true, uri, name, connectTimeoutMs: 2000 })
    .overrideProvider(AccessTokenService).useValue(new AccessTokenService(authTestConfig({
      JWT_SECRET: randomUUID() + randomUUID(),
    }))).compile();
  const app = module.createNestApplication({ logger: false });
  configureHttpApplication(app);
  try {
    await app.init();
    for (const identifier of ['JWT-MANUAL', ' JWT-MANUAL@EXAMPLE.INVALID ']) {
      const response = await request(app.getHttpServer()).post('/v1/auth/sign-in')
        .send({ identifier, password }).expect(200).expect('Cache-Control', 'no-store');
      const me = await request(app.getHttpServer()).get('/v1/auth/me')
        .set('Authorization', `Bearer ${response.body.accessToken}`).expect(200);
      assert.deepEqual(me.body, {
        id: 'account-jwt-manual-member', role: 'member', memberId: 'jwt-manual-member',
      });
    }
    await request(app.getHttpServer()).post('/v1/auth/sign-in')
      .send({ identifier: 'jwt-manual', password: password.trim() }).expect(401);
  } finally {
    await app.close();
  }
});
