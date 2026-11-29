import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';

test('Vercel bootstrap initializes an HTTP handler without binding an application listener', { timeout: 10000 }, async () => {
  const originalVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  const { startup } = await import('../../../backend/src/main');
  const app = await startup;
  try {
    assert.equal(app.getHttpServer().listening, false);
    const handler = app.getHttpAdapter().getInstance();
    assert.equal(typeof handler, 'function');
    const health = await request(handler).get('/api/health').expect(200);
    assert.deepEqual(health.body, { service: '179fc-mms-backend', status: 'ok' });
    const readiness = await request(handler).get('/api/health/ready').expect(503);
    assert.deepEqual(readiness.body, {
      service: '179fc-mms-backend', status: 'not_ready', database: 'disabled',
    });
    await request(handler).get('/health').expect(404);
    assert.equal(app.getHttpServer().listening, false);
  } finally {
    await app.close();
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
  }
});
