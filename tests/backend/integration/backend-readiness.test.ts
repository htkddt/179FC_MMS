import assert from 'node:assert/strict';
import test from 'node:test';

test('backend connects to disposable MongoDB and reports ready over HTTP', { timeout: 20000 }, async () => {
  const uri = process.env.DATABASE_URI ?? '';
  const databaseName = process.env.DATABASE_NAME ?? '';
  assert.equal(/^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(uri), true,
    'Database smoke test requires a credential-free loopback URI');
  assert.equal(/^179fc_[a-z0-9_]+_local$/.test(databaseName), true,
    'Database smoke test requires a disposable local database name');
  const originalPort = process.env.PORT;
  process.env.PORT = '0';
  const { startup } = await import('../../../backend/src/main');
  const app = await startup;
  try {
    assert.ok(app, 'Backend startup must finish with a ready application');
    const port = app.getHttpServer().address().port;
    const response = await fetch(`http://127.0.0.1:${port}/health/ready`, {
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      service: '179fc-mms-backend', status: 'ok', database: 'ready',
    });
  } finally {
    await app?.close();
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
  }
});
