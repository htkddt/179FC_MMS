// Vercel compiles this source graph with the existing Nest decorator metadata.
// An explicit ESM entrypoint avoids relying on Node's require(ESM) support.
import { startup } from './src/main.ts';

// Await database/module initialization and expose the native Express handler.
// A listening side effect alone can be missed by Vercel's server detector.
const app = await startup;
export default app.getHttpAdapter().getInstance();
