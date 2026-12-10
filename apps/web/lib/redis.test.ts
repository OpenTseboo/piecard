import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { isOnline } from './redis.ts';

test('isOnline treats a hanging realtime as offline', async () => {
  const srv = createServer(() => {}).listen(0); // never answers
  const { port } = srv.address() as { port: number };
  process.env.REALTIME_INTERNAL_URL = `http://127.0.0.1:${port}`;
  try {
    const t = Date.now();
    assert.equal(await isOnline('w', 'u', 100), false);
    assert.ok(Date.now() - t < 1000);
  } finally { srv.closeAllConnections(); srv.close(); delete process.env.REALTIME_INTERNAL_URL; }
});

test('isOnline treats an unreachable realtime as offline', async () => {
  process.env.REALTIME_INTERNAL_URL = 'http://127.0.0.1:1';
  try { assert.equal(await isOnline('w', 'u'), false); } finally { delete process.env.REALTIME_INTERNAL_URL; }
});
