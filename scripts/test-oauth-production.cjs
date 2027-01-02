// Run after npm run build. Exercise the production HTTP server, including Next.js header rules.
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { createServer } = require('node:net');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { resolve } = require('node:path');

async function main() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(done => listener.close(done));
  const origin = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [resolve(process.argv[2] ?? '.next/standalone/server.js')], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      NEXTAUTH_URL: origin,
      NEXTAUTH_SECRET: randomBytes(32).toString('hex'),
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    let ready;
    for (let i = 0; i < 80 && child.exitCode === null; i++) {
      ready = await fetch(origin + '/auth/signin', { redirect: 'manual', signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (ready) break;
      await pause(125);
    }
    assert.equal(ready?.status, 200, 'sign-in page');
    assert.equal(ready.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    console.log('PASS sign-in page keeps default policy');
    const failures = [];
    for (const provider of ['google', 'azure-ad']) {
      const path = '/api/auth/callback/' + provider;
      for (const [query, status, label] of [
        ['error=access_denied', 303, 'OAuthProviderError'],
        ['code=interrupted-test', 303, 'OAuthSessionExpired'],
        ['', 400, null],
      ]) {
        for (const method of ['GET', 'POST']) {
          const url = origin + path + (method === 'GET' && query ? '?' + query : '');
          const res = await fetch(url, {
            redirect: 'manual', method,
            body: method === 'POST' ? new URLSearchParams(query) : undefined,
          });
          const name = [provider, method, label || 'malformed'].join(' ');
          assert.equal(res.status, status, name);
          assert.equal(res.headers.get('location'), label ? '/auth/signin?error=' + label : null);
          assert.match(res.headers.get('cache-control'), /no-store/);
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
          assert.ok(res.headers.get('content-security-policy'));
          if (res.headers.get('referrer-policy') !== 'no-referrer') failures.push(name);
        }
      }
    }
    console.log('Callback policy failures', failures.length, 'of 12');
    assert.deepEqual(failures, []);
  } finally {
    if (child.exitCode === null) {
      const closed = once(child, 'exit');
      child.kill('SIGTERM');
      await closed;
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
