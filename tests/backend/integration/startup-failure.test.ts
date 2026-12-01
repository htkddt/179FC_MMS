import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

test('real bootstrap rejects and exits when database initialization fails without logging credentials', { timeout: 15000 }, async () => {
  // A disposable loopback peer closes each socket before the MongoDB handshake.
  // It needs no external database and never receives an authentication payload.
  const peer = createServer(socket => socket.destroy());
  await new Promise<void>(done => peer.listen(0, '127.0.0.1', done));
  const address = peer.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const result = await promisify(execFile)(process.execPath, [
      '--require', require.resolve('ts-node/register'),
      resolve(__dirname, '../../../backend/src/main.ts'),
    ], {
      cwd: resolve(__dirname, '../../../backend'),
      env: {
        ...process.env, PORT: '0', DATABASE_ENABLED: 'true',
        DATABASE_URI: `mongodb://synthetic:synthetic-secret-do-not-log@127.0.0.1:${address.port}`,
        DATABASE_NAME: '179fc_startup_failure_local', DATABASE_CONNECT_TIMEOUT_MS: '200',
      },
      timeout: 10000,
    }).then(() => undefined, (error: { code: unknown; killed?: boolean; stdout: string; stderr: string }) => error);
    assert.ok(result, 'Unavailable database must fail process startup');
    assert.equal(result.killed, false, 'Startup must reject instead of hanging until the child timeout');
    assert.equal(result.code, 1);
    const output = `${result.stdout}\n${result.stderr}`;
    assert.match(output, /MongoDB startup failed \[(NETWORK_CONNECTION_FAILED|SERVER_SELECTION_TIMEOUT)\]/);
    assert.doesNotMatch(output, /synthetic-secret-do-not-log|mongodb:\/\/|Nest application successfully started/);
  } finally {
    await new Promise<void>((done, reject) => peer.close(error => error ? reject(error) : done()));
  }
});
