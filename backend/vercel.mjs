// Vercel compiles this source graph with the existing Nest decorator metadata.
// An explicit ESM entrypoint avoids relying on Node's require(ESM) support.
import { startup } from './src/main.ts';

// Database initialization is asynchronous. Listen before Vercel inspects the module.
await startup;
