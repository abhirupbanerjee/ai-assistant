import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { checkCitation, CitationHealth, probeUrl } from './citation-health';
import { ResearchEvidence } from './research-turn';

const url = 'https://gov.sr/digitale-uittreksel-en-nationaliteitsverklaringen';
const link = '[extract](' + url + ')';
const signal = new AbortController().signal;

test('404 and gone are stale, temporary or restricted responses are unknown', async () => {
  for (const status of [200, 206, 403, 404, 405, 410, 429, 500, 503]) {
    const expected = status === 404 || status === 410 ? 'stale' : status < 300 ? 'reachable' : 'unknown';
    assert.equal(await checkCitation(url, signal, async () => ({ status })), expected);
  }
  assert.equal(
    await checkCitation(url, signal, async () => {
      throw Error('DNS');
    }),
    'unknown',
  );
});
test('only public HTTPS targets are eligible, including each redirect', async () => {
  for (const raw of [
    'http://gov.sr',
    'https://user:secret@gov.sr',
    'https://192.168.1.1',
    'https://[::1]',
    'https://gov.sr:8000/',
    'https://localhost/',
    'https://host.internal',
    'https://x.org/?signature=secret',
    'https://x.org/?api_key=key',
  ]) {
    assert.equal(probeUrl(raw), undefined);
    let hops = 0;
    assert.equal(
      await checkCitation(url, signal, async () => {
        hops++;
        return { status: 302, location: raw };
      }),
      'unknown',
    );
    assert.equal(hops, 1);
  }
  let n = 0;
  assert.equal(
    await checkCitation(url, signal, async (u) =>
      u.pathname === '/live' ? { status: 200 } : { status: 301, location: '/live' },
    ),
    'reachable',
  );
  assert.equal(
    await checkCitation(url, signal, async () => {
      n++;
      return { status: 302, location: '/loop' };
    }),
    'unknown',
  );
  assert.equal(n, 3);
});
test('native transport rejects mixed public and private DNS at socket resolution', async () => {
  const dnsMock = mock.method(dns, 'lookup', (...args: unknown[]) => {
    const cb = args[2] as (e: null, addrs: object[]) => void;
    cb(null, [
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
  });
  let failure: Error | null = null;
  const httpsMock = mock.method(https, 'request', (...args: unknown[]) => {
    const options = args[1] as {
      agent: boolean;
      lookup: (host: string, options: object, cb: (e: Error | null) => void) => void;
    };
    const req = Object.assign(new EventEmitter(), {
      end: () =>
        options.lookup('gov.sr', {}, (error) => {
          failure = error;
          req.emit('error', error);
        }),
    });
    assert.equal(options.agent, false);
    return req;
  });
  try {
    assert.equal(await checkCitation(url, signal), 'unknown');
    assert.match(String(failure), /Unverified/);
  } finally {
    httpsMock.mock.restore();
    dnsMock.mock.restore();
  }
});
test('split citations, duplicate URLs, fragments and source restoration stay consistent', async () => {
  const stream: string[] = [];
  let calls = 0;
  const h = new CitationHealth(
    'split',
    (chunk) => stream.push(chunk),
    async () => {
      calls++;
      return { status: 404 };
    },
  );
  const ev = new ResearchEvidence(h);
  const raw = JSON.stringify({
    results: [
      { url, content: 'old' },
      { url: 'https://gov.sr/other', content: 'other' },
    ],
  });
  const view = ev.project('web_search', raw, 1, 1)!;
  const msg = { content: view.content };
  ev.save(msg, undefined, raw, view.digest);
  const answer = 'Source **' + link + '** and [again](' + url + '#step).';
  for (const c of answer) h.push(c);
  const final = await h.finish(answer);
  assert.equal(stream.join(''), final);
  assert.equal(final, 'Source **extract (source unavailable)** and again (source unavailable).');
  assert.equal(calls, 1);
  assert.equal(h.summary().citedStale, 1);
  ev.compact();
  assert.doesNotMatch(msg.content, /nationaliteitsverklaringen/);
  assert.doesNotMatch(ev.restore(msg).content, /nationaliteitsverklaringen/);
  assert.match(ev.restore(msg).content, /other/);
  assert.match(ev.read({ id: 'W1' }), /no longer available/);
  assert.doesNotMatch(JSON.stringify(h.summary()), /gov.sr/);
});
test('alternate requires a reachable exact evidence match on the same host', async () => {
  const other = 'https://gov.sr/official';
  const text = 'Published authority paragraph. '.repeat(10);
  const h = new CitationHealth('equivalent', undefined, async (u) => ({
    status: u.href === other ? 200 : 410,
  }));
  for (const row of [
    { url, content: text },
    { url: 'https://example.org/other', content: text },
    { url: 'https://gov.sr/unrelated', content: 'different' },
    { url: other, content: text },
  ])
    h.register(row);
  assert.equal(await h.finish(link), '[extract](' + other + ')');
  assert.equal(h.summary().requests, 2);
});
test('turn scope and cache cannot promote arbitrary model text to a network call', async () => {
  let calls = 0;
  const probe = async () => {
    calls++;
    return { status: 410 };
  };
  const a = new CitationHealth('a', undefined, probe);
  assert.equal(await a.finish(link), link);
  assert.equal(calls, 0);
  for (const scope of ['a', 'a', 'b']) {
    const h = new CitationHealth(scope, undefined, probe);
    h.register({ url });
    await h.finish(link);
  }
  assert.equal(calls, 2);
});
test('a deadline preserves the original citation and aborts outstanding requests', async () => {
  let aborted = false;
  let seen = '';
  const h = new CitationHealth(
    'deadline',
    (chunk) => (seen += chunk),
    (_url, abort) =>
      new Promise((_ok, reject) => {
        abort.addEventListener('abort', () => {
          aborted = true;
          reject(Error('cancelled'));
        });
      }),
  );
  h.register({ url });
  h.push('before ' + link + ' after');
  assert.equal(seen, 'before ');
  const final = await h.finish('before ' + link + ' after', 10);
  assert.equal(final, 'before ' + link + ' after');
  assert.equal(seen, final);
  assert.equal(aborted, true);
  assert.equal(h.summary().citedUnknown, 1);
});
test('primary preview catches a late citation without loading the full batch', async () => {
  const h = new CitationHealth('early', undefined, async () => ({ status: 404 }));
  const results = [{ url: 'https://example.org/post' }, { url: 'https://agency.gov.sr/' }, { url }];
  h.preview(JSON.stringify({ results }));
  await wait(5);
  assert.equal(h.summary().checked, 1);
  assert.equal(h.summary().warmed, 1);
  assert.equal(await h.finish(link, 0), 'extract (source unavailable)');
});
test('active and total probe budgets hold on long answers and redirects', async () => {
  let active = 0,
    peak = 0;
  const h = new CitationHealth('bounded', undefined, async () => {
    peak = Math.max(peak, ++active);
    await wait(3);
    active--;
    return { status: 200 };
  });
  let text = '';
  for (let i = 0; i < 40; i++) {
    const target = 'https://example.org/' + i;
    h.register({ url: target });
    text += '[ref](' + target + ') ';
  }
  assert.equal(await h.finish(text), text);
  assert.equal(peak, 5);
  assert.equal(h.summary().requests, 24);
  assert.equal(h.summary().skipped, 16);
});

test('late status updates remove stale evidence from a previously compacted model round', async () => {
  const h = new CitationHealth('refresh', undefined, async () => ({ status: 404 }));
  const ev = new ResearchEvidence(h);
  const raw = JSON.stringify({ results: [{ url, content: 'source text' }] });
  const view = ev.project('web_search', raw, 1, 0)!;
  const message = { content: view.content },
    native = { content: view.content };
  ev.save(message, native, raw, view.digest);
  ev.compact();
  h.preview(raw);
  await wait(5);
  ev.compact(false);
  assert.doesNotMatch(message.content, /nationaliteitsverklaringen/);
  assert.equal(message.content, native.content);
  await h.finish('');
});

test('review exposes working alternatives before synthesis without truncating the current batch', async () => {
  const h = new CitationHealth('quality', undefined, async (u) => ({
    status: u.pathname === '/live' ? 200 : 410,
  }));
  const ev = new ResearchEvidence(h);
  const content = 'a'.repeat(900);
  const raw = JSON.stringify({
    results: [
      { url, content },
      { url: 'https://gov.sr/live', content: 'b' + content },
    ],
  });
  h.preview(raw, true);
  const view = ev.project('web_search', raw, 1, 0)!;
  const message = { content: view.content };
  ev.save(message, undefined, raw, view.digest);
  await h.review();
  ev.compact(false);
  const rows = JSON.parse(message.content).results;
  assert.deepEqual(
    rows.map((row: { url: string }) => row.url),
    ['https://gov.sr/live'],
  );
  assert.equal(rows[0].reachable, true);
  assert.equal(rows[0].passage.length, 901);
  ev.compact();
  assert.ok(JSON.parse(message.content).results[0].passage.length < 901);
  await h.finish('');
});
