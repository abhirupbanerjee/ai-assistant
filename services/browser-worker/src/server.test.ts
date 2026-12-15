import test from 'node:test';
import assert from 'node:assert/strict';

// loadConfig validates the sidecar secret at import; use only a synthetic value.
process.env.BROWSER_WORKER_SHARED_SECRET = 'synthetic-health-test-secret';
process.env.BROWSER_ALLOWLIST = 'preview--notes.example.test';

test('health exposes only liveness and preview capabilities, without a browser session', async () => {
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
    assert.deepEqual(await response.json(), { ok: true, capabilities: { siteSmoke: true, responsiveReview: true } });
    assert.equal(response.headers.get('set-cookie'), null);
    const endpoint='http://127.0.0.1:'+address.port+'/profile-sessions';
    const headers={authorization:'Bearer '+process.env.BROWSER_WORKER_SHARED_SECRET};
    const oldSecret=process.env.BROWSER_PROFILE_SECRET, oldKey=process.env.BROWSER_PROFILE_KEY;
    try {
      process.env.BROWSER_PROFILE_SECRET='synthetic-app-profile-secret-for-testing';
      process.env.BROWSER_PROFILE_KEY='1'.repeat(64);
      assert.equal((await fetch(endpoint,{headers})).status,403);
      assert.equal((await fetch(endpoint,{method:'POST',headers,body:'{}'})).status,403);
      const ready=await fetch(endpoint,{headers:{...headers,'x-profile-access':process.env.BROWSER_PROFILE_SECRET}});
      assert.deepEqual(await ready.json(),{ready:true});
      assert.equal(ready.headers.get('cache-control'),'no-store');
    } finally {
      if (oldSecret===undefined) delete process.env.BROWSER_PROFILE_SECRET; else process.env.BROWSER_PROFILE_SECRET=oldSecret;
      if (oldKey===undefined) delete process.env.BROWSER_PROFILE_KEY; else process.env.BROWSER_PROFILE_KEY=oldKey;
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
