// Synthetic configuration only. This hostname is never resolved by offline regressions.
export function atlasEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DATABASE_URI: 'mongodb+srv://synthetic:synthetic-secret@cluster.synthetic.mongodb.net/179fc_mms_preview?retryWrites=true&w=majority',
    ATLAS_CI_HOST: 'cluster.synthetic.mongodb.net', DATABASE_NAME: '179fc_mms_preview',
    DATABASE_ENABLED: 'true', DATABASE_CONNECT_TIMEOUT_MS: '10000',
  };
}
