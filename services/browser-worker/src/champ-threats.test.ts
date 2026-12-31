import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseThreats, threatChecker } from './champ-threats';
import { champHostAllowed, publicRead } from './public-read';

const fixture = '# Number of entries: 1000\n' +
  Array.from({length: 1000}, (_, i) => 'blocked' + i + '.test').join('\n');

test('validate publisher count and replace the entire feed on refresh', async () => {
  assert.throws(() => parseThreats('<html>unavailable</html>'));
  assert.throws(() => parseThreats(fixture.replace('1000', '1001')));
  assert.throws(() => parseThreats(fixture.replace('blocked1.test', 'https://invalid.test/')));
  let time = 0, calls = 0, fail = false;
  const check = threatChecker(async () => {
    calls++;
    if (fail) throw Error();
    return parseThreats(calls === 1 ? fixture : fixture.replace('blocked1.test', 'new.test'));
  }, () => time);
  assert.deepEqual(await Promise.all([check('a.blocked1.test'), check('notblocked1.test')]), ['threat', undefined]);
  assert.equal(calls, 1);
  time += 8 * 3600000;
  assert.equal(await check('blocked1.test'), undefined);
  assert.equal(await check('new.test'), 'threat');
  fail = true;
  time += 9 * 3600000;
  assert.equal(await check('new.test'), 'threat');
  assert.equal(await check('public.test'), undefined);
  assert.equal(calls, 3);
  time += 16 * 3600000;
  assert.equal(await check('public.test'), 'feed');
  fail = false;
  time += 300000;
  assert.equal(await check('public.test'), undefined);
});

test('CHAMP checks feed locally before DNS and requires a supported reader', async t => {
  const signal = new AbortController().signal;
  const input = { reader: 'text', nonce: randomUUID(), term: '', url: 'https://a.blocked1.test/' };
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/tif.mini-onlydomains.txt');
    assert.equal(options.redirect, 'error');
    downloads++;
    return new Response(fixture.replace('blocked2.test', 'www.gov.tc'));
  });
  for (const reader of ['static','text','linked','rendered','bonfire','tci']) {
    const url = reader === 'tci' ? 'https://www.gov.tc/publicservice/government-tenders' : input.url;
    const result = await publicRead({...input, reader, url}, [], signal, true);
    assert.deepEqual(result, {nonce: input.nonce, status: 'failed', reason: 'threat'});
  }
  const chat = {...input, reader:undefined};
  assert.deepEqual(await publicRead(chat, [], signal, 'chat'), {nonce:input.nonce,status:'failed',reason:'threat'});
  await assert.rejects(publicRead(input, [], signal, 'chat'));
  await assert.rejects(publicRead({...chat,url:input.url+'?x=1'}, [], signal, 'chat'));
  assert.equal(downloads, 1);
  await assert.rejects(publicRead({...input, reader: undefined}, [], signal, true));
  await assert.rejects(publicRead({...input, threatFeed: 'false'}, [], signal, true));
  assert.deepEqual(await publicRead(input, [], signal), {nonce: input.nonce, status: 'failed', reason: 'host'});
  assert.equal(champHostAllowed('ai.abhirup.app'), true);
  for (const host of ['localhost','host.local','host.internal','127.0.0.1','169.254.169.254','foo..com','bad-.test']) {
    assert.equal(champHostAllowed(host), false);
    assert.deepEqual(await publicRead({...input, url:'https://'+host+'/'}, [], signal, true),
      {nonce: input.nonce, status: 'failed', reason: 'host'});
  }
});

test('CHAMP accepts new domains and DNS must still resolve to public IPv4', async t => {
  const dns = require('node:dns/promises');
  const https = require('node:https');
  const { EventEmitter } = await import('node:events');
  const signal = new AbortController().signal;
  const input = { reader: 'text', nonce: randomUUID(), term: '', threatFeed: false, url: 'https://ai.abhirup.app/' };
  let address = '169.254.169.254';
  const lookup = t.mock.method(dns, 'lookup', async () => ({address, family:4}));
  // Stop at a synthetic redirect. Neither the original nor the redirect goes online.
  const get = t.mock.method(https, 'get', (_url: URL, options: {lookup: Function}, respond: Function) => {
    options.lookup(_url.hostname, {}, (_: unknown, pinned: string) => assert.equal(pinned, '93.184.216.34'));
    respond(Object.assign(new EventEmitter(), {statusCode:302, headers:{}, destroy() {}}));
    return new EventEmitter();
  });
  await publicRead(input, [], signal);
  assert.equal(lookup.mock.callCount(), 0);
  assert.deepEqual(await publicRead(input, [], signal, true), {nonce:input.nonce,status:'failed'});
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(get.mock.callCount(), 0);
  address = '93.184.216.34';
  for (const reader of ['text','static','linked','rendered']) {
    assert.deepEqual(await publicRead({...input,reader}, [], signal, true),
      {nonce: input.nonce,status:'waiting',reason:'redirect'});
  }
  assert.equal(get.mock.callCount(), 4);
});
