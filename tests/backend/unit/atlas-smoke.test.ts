import assert from 'node:assert/strict';
import test from 'node:test';
import { atlasEnvironment, syntheticMongoUri } from '../fixtures/atlas-environment';
import { readinessMarker, runAtlasSmoke, validateAtlasEnvironment, verifyAtlasRuntime } from '../fixtures/atlas-smoke';

test('Atlas target guard accepts only the confirmed preview target before startup', () => {
  const valid = atlasEnvironment();
  const env = validateAtlasEnvironment({ ...valid, PORT: '3000', VERCEL: '1' });
  assert.equal(env.PORT, '0');
  assert.equal(env.VERCEL, '0');
  assert.equal(env.DATABASE_NAME, '179fc_mms_preview');
  for (const path of ['', '/', '/179fc_mms_preview']) {
    validateAtlasEnvironment({ ...valid, DATABASE_URI: syntheticMongoUri({ path, query: 'authSource=admin&tls=true' }) });
  }
  const invalid: NodeJS.ProcessEnv[] = [
    { DATABASE_URI: '' }, { ATLAS_CI_HOST: '' }, { DATABASE_ENABLED: 'false' },
    { DATABASE_NAME: '179fc_mms_production' }, { DATABASE_CONNECT_TIMEOUT_MS: '0' },
    { ATLAS_CI_HOST: 'localhost' }, { ATLAS_CI_HOST: 'cluster.synthetic.mongodb.net.attacker.invalid' },
    { DATABASE_URI: syntheticMongoUri({ scheme: 'mongodb', host: '127.0.0.1:27017' }) },
    { DATABASE_URI: syntheticMongoUri({ host: 'different.synthetic.mongodb.net' }) },
    { DATABASE_URI: syntheticMongoUri({ path: '/179fc_mms_production' }) },
    { DATABASE_URI: syntheticMongoUri({ path: '/%31%37%39fc_mms_production' }) },
    { DATABASE_URI: syntheticMongoUri({ credentials: false }) },
    { DATABASE_URI: 'invalid synthetic-secret' },
    { DATABASE_URI: `${valid.DATABASE_URI}#synthetic-secret` },
    ...['tls=false', 'ssl=false', 'tlsInsecure=true', 'tlsAllowInvalidCertificates=true',
      'tlsAllowInvalidHostnames=true', 'authSource=production', 'srvServiceName=other',
      'serverSelectionTimeoutMS=999999', 'replicaSet=other', 'proxyHost=localhost',
      'appName=synthetic%20secret', 'retryWrites=false', 'TLS=true&tls=false'].map(option => ({
        DATABASE_URI: `${valid.DATABASE_URI}&${option}`,
      })),
  ];
  for (const delta of invalid) {
    // runAtlasSmoke validates before spawning anything, so these cannot reach a driver.
    assert.throws(() => runAtlasSmoke({ ...valid, ...delta }), (error: Error) => {
      assert.match(error.message, /^Atlas smoke failed \[[A-Z_]+\]\.$/);
      assert.doesNotMatch(error.message, /synthetic|mongodb|production|127\.0\.0\.1/);
      assertRedacted(error.message, delta.DATABASE_URI || valid.DATABASE_URI!);
      return true;
    });
  }
});

function assertRedacted(message: string, sensitive: string): void {
  assert.equal(message.includes(sensitive), false, 'Raw parser/runtime input must stay private');
  if (!sensitive.startsWith('mongodb')) return;
  const uri = new URL(sensitive);
  for (const value of [uri.username, uri.password, uri.hostname]) {
    if (value) assert.equal(message.includes(value), false, 'Generated credentials and host must stay private');
  }
}

test('Atlas runtime requires successful completion, exact readiness evidence and clean logs', () => {
  const sensitive = syntheticMongoUri();
  const success = { error: undefined, signal: null, status: 0, stdout: `${readinessMarker}\n`, stderr: '' };
  verifyAtlasRuntime(success);
  for (const delta of [
    { status: 1 }, { status: null }, { stdout: '' }, { stdout: `prefix ${readinessMarker}\n` },
    { error: new Error(sensitive) }, { signal: 'SIGKILL' as const },
    { stderr: `ERROR ${sensitive}` }, { stderr: `Fatal topology ${sensitive}` },
    { stdout: `\x1b[31mERROR\x1b[0m ${sensitive}\n${readinessMarker}\n` },
  ]) {
    assert.throws(() => verifyAtlasRuntime({ ...success, ...delta }), (error: Error) => {
      assert.match(error.message, /^Atlas smoke failed \[[A-Z_]+\]\.$/);
      assert.doesNotMatch(error.message, /synthetic|mongodb|topology/);
      assertRedacted(error.message, sensitive);
      return true;
    });
  }
  for (const category of ['TLS_HANDSHAKE_FAILED', 'DNS_LOOKUP_FAILED', 'DATABASE_AUTHENTICATION_FAILED',
    'DATABASE_AUTHORIZATION_FAILED', 'NETWORK_CONNECTION_FAILED', 'SERVER_SELECTION_TIMEOUT']) {
    assert.throws(() => verifyAtlasRuntime({ ...success, status: 1, stderr: `[${category}] ${sensitive}` }),
      (error: Error) => {
        assert.equal(error.message, `Atlas smoke failed [${category}].`);
        assertRedacted(error.message, sensitive);
        return true;
      });
  }
});
