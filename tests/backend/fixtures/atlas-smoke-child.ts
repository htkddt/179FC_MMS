import assert from 'node:assert/strict';
import type { INestApplication } from '@nestjs/common';
import { readinessMarker, validateAtlasEnvironment } from './atlas-smoke';

async function smoke(): Promise<void> {
  // Guard again before importing main, which constructs the real MongoClient.
  Object.assign(process.env, validateAtlasEnvironment(process.env));
  let app: INestApplication | undefined;
  try {
    const { startup } = await import('../../../backend/src/main');
    app = await startup;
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
  }
  // Success includes cleanup; the parent also checks process exit and all runtime logs.
  process.stdout.write(`${readinessMarker}\n`);
}

void smoke().catch(() => {
  process.stderr.write('ATLAS_SMOKE_STARTUP_OR_READINESS_FAILED\n');
  process.exitCode = 1;
});
