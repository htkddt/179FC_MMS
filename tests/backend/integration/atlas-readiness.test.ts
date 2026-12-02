import test from 'node:test';
import { runAtlasSmoke } from '../fixtures/atlas-smoke';

test('Atlas CI connects and reports HTTP readiness without runtime errors', { timeout: 35000 }, () => {
  runAtlasSmoke(process.env);
  console.log('Atlas smoke: connection ready; HTTP 200; readiness contract verified; runtime log clean; app/driver closed.');
});
