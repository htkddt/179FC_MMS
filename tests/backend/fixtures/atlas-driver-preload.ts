// Offline regression only: no real DNS/socket/client. Never loaded by test:atlas.
import assert from 'node:assert/strict';
import Module = require('node:module');
const loader = Module as unknown as { _load: (...args: any[]) => any };
const original = loader._load;
let pings = 0;
loader._load = function (id: string, ...args: any[]) {
  if (id !== 'mongodb') return original.call(this, id, ...args);
  return { MongoClient: class {
    async connect() {
      if (process.env.ATLAS_FIXTURE_MODE === 'startup-failure') {
        throw { code: 18, message: 'mongodb+srv://synthetic-secret@cluster.synthetic.mongodb.net' };
      }
    }
    db(name: string) {
      assert.equal(name, '179fc_mms_preview');
      return { command: async (command: unknown) => {
        assert.deepEqual(command, { ping: 1 }, 'Only ping may reach the driver');
        pings++;
        if (process.env.ATLAS_FIXTURE_MODE === 'readiness-failure' && pings > 1) throw new Error('synthetic-secret');
        if (process.env.ATLAS_FIXTURE_MODE === 'runtime-error') console.error('ERROR synthetic-secret');
        return { ok: 1 };
      } };
    }
    async close() { process.stdout.write('ATLAS_FIXTURE_CLIENT_CLOSED\n'); }
  } };
};
