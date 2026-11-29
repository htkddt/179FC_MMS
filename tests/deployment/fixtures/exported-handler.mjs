import assert from 'node:assert/strict';
import { createServer, Server } from 'node:http';
import { pathToFileURL } from 'node:url';

// During Vercel initialization the app must export a handler without opening
// its own listener. The platform owns the request server after initialization.
const listen = Server.prototype.listen;
Server.prototype.listen = function () {
  throw new Error('Vercel module initialization must not open an HTTP listener');
};
const entrypoint = await import(pathToFileURL(process.argv[2]).href);
assert.equal(typeof entrypoint.default, 'function', 'Vercel requires an exported request handler');
Server.prototype.listen = listen;
const server = createServer(entrypoint.default);
server.listen(0, '127.0.0.1', () => {
  process.send({ url: `http://127.0.0.1:${server.address().port}` });
});
