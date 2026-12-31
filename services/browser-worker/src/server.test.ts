import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser } from 'playwright';
import { browserFailure } from './readiness';

// loadConfig validates the sidecar secret at import; use only a synthetic value.
process.env.BROWSER_WORKER_SHARED_SECRET = 'synthetic-health-test-secret';
process.env.BROWSER_ALLOWLIST = 'preview--notes.example.test';

test('health stays public, while a blank-page probe requires authentication and reports launch failures', async t => {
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
    const champ = 'http://127.0.0.1:'+address.port+'/champ-read';
    const request = {reader:'text',term:'',url:'https://host.internal/',nonce:'a'.repeat(36),threatFeed:false};
    assert.equal((await fetch(champ,{method:'POST',body:JSON.stringify(request)})).status,401);
    assert.deepEqual(await (await fetch(champ,{method:'POST',headers,body:JSON.stringify(request)})).json(),
      {nonce:request.nonce,status:'failed',reason:'host'});
    assert.equal((await fetch(champ,{method:'POST',headers,body:JSON.stringify({...request,reader:'chat'})})).status,400);
    for (const path of ['/comparison-read','/public-sessions']) {
      const route = new URL(path,champ);
      const options = {method:'POST',body:JSON.stringify(request)};
      assert.equal((await fetch(route,options)).status,401);
      assert.equal((await fetch(route,{...options,headers})).status,400);
    }
    const check = 'http://127.0.0.1:' + address.port + '/public-read/hosts';
    const body = JSON.stringify({ hosts: ['preview--notes.example.test', 'other.example.test', 'localhost', '*.example.test'] });
    assert.equal((await fetch(check, {method:'POST',body})).status,401);
    assert.deepEqual(await (await fetch(check,{method:'POST',headers,body})).json(), {allowed:[true,false,false,false]});
    assert.equal((await fetch(check,{method:'POST',headers,body:'{"hosts":[42]}'})).status,400);
    const probe = 'http://127.0.0.1:' + address.port + '/ready';
    let launches = 0;
    const launch = t.mock.method(chromium, 'launch', async () => {
      launches++;
      throw Error('Failed to move to new namespace: synthetic-private-URL');
    });
    assert.equal((await fetch(probe)).status,401);
    assert.equal(launches,0);
    const failed = await fetch(probe,{headers});
    assert.equal(failed.status,503);
    assert.deepEqual(await failed.json(),{ready:false,reason:'sandbox_unavailable'});
    assert.equal(launches,1);
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/health`)).status,200);
    assert.equal(launches,1);
    let closed = 0;
    launch.mock.mockImplementation(async () => ({
      isConnected: () => true, on: () => {},
      newContext: async () => ({
        newPage: async () => ({url: () => 'about:blank', isClosed: () => false}),
        close: async () => { closed++; },
      }),
    } as unknown as Browser));
    const recovered = await fetch(probe,{headers});
    assert.equal(recovered.status,200);
    assert.deepEqual(await recovered.json(),{ready:true});
    assert.equal(closed,1);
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

test('browser diagnostics use fixed labels and never echo exception details', () => {
  for (const [message, expected] of [
    ["Executable doesn't exist", 'missing_executable'],
    ['Failed to move to new namespace: Operation not permitted', 'sandbox_unavailable'],
    ['EROFS: read-only file system', 'read_only_storage'],
    ['EACCES', 'permission_denied'],
    ['ENOSPC', 'storage_full'],
    ['browser closed', 'browser_closed'],
    ['unexpected error', 'unknown'],
  ]) assert.equal(browserFailure(Error(message+' synthetic-private-URL')), expected);
});
