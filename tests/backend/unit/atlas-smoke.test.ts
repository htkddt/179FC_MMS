import assert from 'node:assert/strict';
import test from 'node:test';
import { atlasEnvironment } from '../fixtures/atlas-environment';
import { readinessMarker, runAtlasSmoke, validateAtlasEnvironment, verifyAtlasRuntime } from '../fixtures/atlas-smoke';

test('Atlas target guard accepts only the confirmed preview target before startup', () => {
  const valid = atlasEnvironment();
  const env = validateAtlasEnvironment({ ...valid, PORT: '3000', VERCEL: '1' });
  assert.equal(env.PORT, '0');
  assert.equal(env.VERCEL, '0');
  assert.equal(env.DATABASE_NAME, '179fc_mms_preview');
  for (const suffix of ['', '/', '/179fc_mms_preview?authSource=admin&tls=true']) {
    validateAtlasEnvironment({ ...valid, DATABASE_URI: `mongodb+srv://synthetic:synthetic-secret@cluster.synthetic.mongodb.net${suffix}` });
  }
  const invalid: NodeJS.ProcessEnv[] = [
    { DATABASE_URI: '' }, { ATLAS_CI_HOST: '' }, { DATABASE_ENABLED: 'false' },
    { DATABASE_NAME: '179fc_mms_production' }, { DATABASE_CONNECT_TIMEOUT_MS: '0' },
    { ATLAS_CI_HOST: 'localhost' }, { ATLAS_CI_HOST: 'cluster.synthetic.mongodb.net.attacker.invalid' },
    { DATABASE_URI: 'mongodb://synthetic:synthetic-secret@127.0.0.1:27017/179fc_mms_preview' },
    { DATABASE_URI: 'mongodb+srv://synthetic:synthetic-secret@different.synthetic.mongodb.net/179fc_mms_preview' },
    { DATABASE_URI: 'mongodb+srv://synthetic:synthetic-secret@cluster.synthetic.mongodb.net/179fc_mms_production' },
    { DATABASE_URI: 'mongodb+srv://synthetic:synthetic-secret@cluster.synthetic.mongodb.net/%31%37%39fc_mms_production' },
    { DATABASE_URI: 'mongodb+srv://cluster.synthetic.mongodb.net/179fc_mms_preview' },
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
      return true;
    });
  }
});

test('Atlas runtime requires successful completion, exact readiness evidence and clean logs', () => {
  const success = { error: undefined, signal: null, status: 0, stdout: `${readinessMarker}\n`, stderr: '' };
  verifyAtlasRuntime(success);
  for (const delta of [
    { status: 1 }, { status: null }, { stdout: '' }, { stdout: `prefix ${readinessMarker}\n` },
    { error: new Error('mongodb+srv://synthetic-secret') }, { signal: 'SIGKILL' as const },
    { stderr: 'ERROR mongodb+srv://synthetic-secret' }, { stderr: 'Fatal topology synthetic-secret' },
    { stdout: `\x1b[31mERROR\x1b[0m synthetic-secret\n${readinessMarker}\n` },
  ]) {
    assert.throws(() => verifyAtlasRuntime({ ...success, ...delta }), (error: Error) => {
      assert.match(error.message, /^Atlas smoke failed \[[A-Z_]+\]\.$/);
      assert.doesNotMatch(error.message, /synthetic|mongodb|topology/);
      return true;
    });
  }
  for (const category of ['TLS_HANDSHAKE_FAILED', 'DNS_LOOKUP_FAILED', 'DATABASE_AUTHENTICATION_FAILED',
    'DATABASE_AUTHORIZATION_FAILED', 'NETWORK_CONNECTION_FAILED', 'SERVER_SELECTION_TIMEOUT']) {
    assert.throws(() => verifyAtlasRuntime({ ...success, status: 1, stderr: `[${category}] synthetic-secret` }),
      new RegExp(`^Error: Atlas smoke failed \\[${category}\\]\\.$`));
  }
});
