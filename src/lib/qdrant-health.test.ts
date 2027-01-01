import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { promisify } from 'node:util';
import { parse } from 'yaml';

test('Qdrant probes require a successful /readyz response in both Compose files', async t => {
  const commands = ['docker-compose.yml', 'docker-compose.local.yml'].map(file =>
    parse(readFileSync(file, 'utf8')).services.qdrant.healthcheck.test as string[]);
  assert.deepEqual(commands[0], commands[1]);
  const [mode, shell, flags, script] = commands[0];
  assert.equal(mode, 'CMD');
  let status = 503;
  const server = createServer((req, res) => {
    res.writeHead(req.method === 'GET' && req.url === '/readyz' ? status : 404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  // Resolve Compose's literal dollar escape and point only at the disposable listener.
  const probe = script.replaceAll('$$', '$').replace('/127.0.0.1/6333', '/127.0.0.1/' + address.port);
  const run = () => promisify(execFile)(shell, [flags, probe], { timeout: 7000 });
  await assert.rejects(run(), { code: 1 });
  status = 200;
  await run();
});
