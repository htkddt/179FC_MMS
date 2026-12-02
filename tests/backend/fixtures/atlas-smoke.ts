import { spawnSync, SpawnSyncReturns } from 'node:child_process';
import { resolve } from 'node:path';

const databaseName = '179fc_mms_preview';
export const readinessMarker = 'ATLAS_SMOKE_READY_AND_CLOSED';

function fail(reason: string): never {
  // Never include a supplied value or a raw URL/driver/child-process error.
  throw new Error(`Atlas smoke failed [${reason}].`);
}

export function validateAtlasEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const uri = environment.DATABASE_URI?.trim();
  const host = environment.ATLAS_CI_HOST?.trim();
  if (!uri || !host) fail('MISSING_CONFIGURATION');
  if (environment.DATABASE_ENABLED !== 'true' || environment.DATABASE_NAME !== databaseName ||
      environment.DATABASE_CONNECT_TIMEOUT_MS !== '10000') fail('INVALID_CONFIGURATION');
  // Only SRV Atlas targets; the owner confirms this hostname independently of the URI.
  if (!/^[a-z0-9-]+\.[a-z0-9-]+\.mongodb\.net$/.test(host)) fail('INVALID_ATLAS_HOST');
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'mongodb+srv:' || parsed.hostname !== host || parsed.port ||
        parsed.hash || !parsed.username || !parsed.password || /\s/.test(uri)) fail('UNSAFE_TARGET');
    const path = decodeURIComponent(parsed.pathname);
    if (path !== '' && path !== '/' && path !== `/${databaseName}`) fail('UNSAFE_DATABASE');
    // Fail closed for routing, TLS, driver logging, or unknown options. No target overrides.
    const seen = new Set<string>();
    for (const [key, value] of parsed.searchParams) {
      const name = key.toLowerCase();
      if (seen.has(name)) fail('UNSAFE_URI_OPTIONS');
      seen.add(name);
      if ((name === 'tls' || name === 'ssl') && value === 'true') continue;
      if (name === 'authsource' && ['admin', databaseName].includes(value)) continue;
      if (['retryreads', 'retrywrites'].includes(name) && ['true', 'false'].includes(value)) continue;
      if (name === 'w' && value === 'majority') continue;
      if (name === 'appname' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)) continue;
      fail('UNSAFE_URI_OPTIONS');
    }
  } catch (error) {
    if (error instanceof Error && /^Atlas smoke failed \[[A-Z_]+\]\.$/.test(error.message)) throw error;
    fail('INVALID_URI');
  }
  return {
    ...environment, DATABASE_URI: uri, ATLAS_CI_HOST: host, PORT: '0', VERCEL: '0',
  };
}

export function verifyAtlasRuntime(result: Pick<SpawnSyncReturns<string>, 'error' | 'signal' | 'status' | 'stdout' | 'stderr'>): void {
  if (result.error || result.signal) fail('RUNTIME_TIMEOUT_OR_PROCESS_FAILURE');
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');
  if (result.status !== 0) {
    const category = output.match(/\[(TLS_HANDSHAKE_FAILED|DNS_LOOKUP_FAILED|DATABASE_AUTHENTICATION_FAILED|DATABASE_AUTHORIZATION_FAILED|NETWORK_CONNECTION_FAILED|SERVER_SELECTION_TIMEOUT|DATABASE_STARTUP_FAILED)\]/)?.[1];
    fail(category ?? 'STARTUP_OR_READINESS_FAILED');
  }
  if (/\b(error|fatal)\b/i.test(output)) fail('RUNTIME_ERROR_LOG');
  if (!output.split(/\r?\n/).includes(readinessMarker)) fail('MISSING_READINESS_EVIDENCE');
}

export function runAtlasSmoke(environment: NodeJS.ProcessEnv): void {
  const env = validateAtlasEnvironment(environment);
  const result = spawnSync(process.execPath, [
    '--require', require.resolve('ts-node/register'),
    resolve(__dirname, 'atlas-smoke-child.ts'),
  ], {
    env, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  verifyAtlasRuntime(result);
}
