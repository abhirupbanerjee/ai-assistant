import test from 'node:test';
import assert from 'node:assert/strict';

// loadConfig validates the sidecar secret at import; use only a synthetic value.
process.env.BROWSER_WORKER_SHARED_SECRET = 'synthetic-health-test-secret';
process.env.BROWSER_ALLOWLIST = 'preview--notes.example.test';

test('health exposes only liveness and site-smoke capability, without a browser session', async () => {
  const { server } = require('./server') as typeof import('./server');
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, capabilities: { siteSmoke: true } });
    assert.equal(response.headers.get('set-cookie'), null);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
