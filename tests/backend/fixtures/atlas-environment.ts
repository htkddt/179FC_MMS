import { randomUUID } from 'node:crypto';

// Generate parser input in memory. No stored credentials or real Atlas connection.
// Offline regressions preload a fake driver; this hostname is never resolved.
export function syntheticMongoUri({
  scheme = 'mongodb+srv', host = 'cluster.synthetic.mongodb.net',
  path = '/179fc_mms_preview', query = 'retryWrites=true&w=majority',
  credentials = true,
} = {}): string {
  const uri = new URL(`${scheme}://${host}`);
  if (credentials) {
    uri.username = `fixture_${randomUUID()}`;
    uri.password = randomUUID();
  }
  uri.pathname = path;
  uri.search = query;
  return uri.toString();
}

export function atlasEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DATABASE_URI: syntheticMongoUri(),
    ATLAS_CI_HOST: 'cluster.synthetic.mongodb.net', DATABASE_NAME: '179fc_mms_preview',
    DATABASE_ENABLED: 'true', DATABASE_CONNECT_TIMEOUT_MS: '10000',
  };
}
