import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { atlasEnvironment } from '../fixtures/atlas-environment';
import { verifyAtlasRuntime } from '../fixtures/atlas-smoke';

test('offline Atlas regression exercises real bootstrap, HTTP readiness, cleanup and failures', { timeout: 60000 }, () => {
  for (const mode of ['ready', 'startup-failure', 'readiness-failure', 'runtime-error']) {
    const environment = atlasEnvironment();
    const result = spawnSync(process.execPath, [
      '--require', require.resolve('ts-node/register'),
      '--require', resolve(__dirname, '../fixtures/atlas-driver-preload.ts'),
      resolve(__dirname, '../fixtures/atlas-smoke-child.ts'),
    ], {
      env: { ...environment, ATLAS_FIXTURE_MODE: mode }, encoding: 'utf8',
      timeout: 12000, killSignal: 'SIGKILL', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /ATLAS_FIXTURE_CLIENT_CLOSED/);
    if (mode === 'ready') verifyAtlasRuntime(result);
    else {
      assert.throws(() => verifyAtlasRuntime(result), (error: Error) => {
        assert.match(error.message, /Atlas smoke failed/);
        assert.doesNotMatch(error.message, /synthetic-secret|mongodb|cluster/);
        const uri = new URL(environment.DATABASE_URI!);
        for (const value of [environment.DATABASE_URI!, uri.username, uri.password]) {
          assert.equal(error.message.includes(value), false);
        }
        return true;
      });
      assert.equal(result.status, mode === 'runtime-error' ? 0 : 1);
    }
  }
});
