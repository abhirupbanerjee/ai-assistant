import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium } from 'playwright';
import { compareText, maxVisibleText } from './champ-text';
import { extract, publicRead } from './public-read';
import { renderPublic } from './champ-render';

test('full text ignores extra whitespace and includes the full title and body', () => {
  const digest = (raw: string, title = 'Title') => compareText(raw, title, '', 'static')?.textComparison.digest;
  assert.equal(digest('a b c'), digest(' a    b\n\n\tc '));
  assert.notEqual(digest('a', 'x'.repeat(200) + 'A'), digest('a', 'x'.repeat(200) + 'B'));
  for (const offset of [0, 399, 400, 401, 60_000, 100_000, 150_000]) {
    const prefix = 'p'.repeat(offset);
    const suffix = 's'.repeat(150_000 - offset);
    assert.notEqual(digest(prefix + 'A' + suffix), digest(prefix + 'B' + suffix));
  }
  assert.equal(digest('x'.repeat(maxVisibleText + 1)), undefined);
  assert.equal(digest('   '), undefined);
});

test('literal phrase matching compares all matching lines and ignores unrelated changes', () => {
  const scan = (raw: string, term = '[Rate] + 5%') => compareText(raw, 'Title', term, 'static')!;
  const lines = '[rate] + 5% first\nOther\n[Rate] + 5% second\nThird [rate] + 5%';
  const before = scan(lines);
  assert.equal(before.textComparison.matches, 3);
  const neighbour = scan(lines.replace('Other', 'Nothing relevant'));
  assert.notEqual(neighbour.excerpt, before.excerpt);
  assert.deepEqual(neighbour.textComparison.digest, before.textComparison.digest);
  assert.notEqual(scan(lines + ' amended').textComparison.digest, before.textComparison.digest);
  const spanning = scan('opening\nTender\nNotice details\nnext', 'tender notice');
  assert.equal(spanning.textComparison.matches, 1);
  assert.notEqual(
    spanning.textComparison.digest,
    scan('opening\nTender\nNotice revised\nnext', 'tender notice').textComparison.digest,
  );
  const repeated = scan('Tender '.repeat(5000) + 'closing', 'tender');
  assert.equal(repeated.textComparison.matches, 5000);
  assert.notEqual(
    repeated.textComparison.digest,
    scan('Tender '.repeat(5000) + 'changed', 'tender').textComparison.digest,
  );
  const noMatch = scan('none');
  assert.equal(noMatch.excerpt, '');
  assert.equal(noMatch.textComparison.matches, 0);
  assert.equal(noMatch.textComparison.digest, scan('still none').textComparison.digest);
  const late = scan('a'.repeat(135000) + ' [RATE] + 5% Late notice');
  assert.equal(late.textComparison.matches, 1);
  assert.match(late.excerpt, /Late notice/);
});

test('discovered pages stay query-free and require the worker allowlist', async () => {
  const input = { reader: 'linked', nonce: randomUUID(), url: 'https://example.test/', term: '' };
  const signal = new AbortController().signal;
  await assert.rejects(publicRead({ ...input, url: input.url + '?page=1' }, ['example.test'], signal));
  assert.equal((await publicRead(input, [], signal)).status, 'failed');
});

const executablePath = process.env.TEST_CHROMIUM_PATH || chromium.executablePath();
test(
  'static and JavaScript pages compare changes at the start, middle and end, including later matches',
  { skip: !existsSync(executablePath) },
  async (t) => {
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const filler = '<p>' + 'boilerplate '.repeat(5500) + '</p>';
    for (const rendered of [false, true]) {
      const read = async (term: string, start = 'First', middle = 'Middle', end = 'Last') => {
        const html =
          '<title>News</title><h1>Notices</h1><p>Notice ' +
          start +
          '</p>' +
          filler +
          '<p>Notice ' +
          middle +
          '</p>' +
          filler +
          '<div hidden>secret</div>' +
          (rendered
            ? '<p id="tail"></p><script>document.getElementById("tail").textContent="Notice ' + end + '"</script>'
            : '<p>Notice ' + end + '</p>');
        const result = rendered
          ? await renderPublic(browser, new URL('https://example.test/'), html, term, async () => undefined)
          : await extract(browser, html, term, undefined, false, 'text');
        assert.ok(result.status === 'ok' && 'textComparison' in result && result.textComparison);
        assert.ok(result.textComparison.characters > 130000);
        assert.equal(result.textComparison.reader, rendered ? 'rendered' : 'static');
        assert.equal(result.textComparison.matches, term ? 4 : null);
        assert.equal(result.excerpt.length, 400);
        assert.doesNotMatch(JSON.stringify(result), /secret|Last|revised/);
        assert.ok(JSON.stringify(result).length < 1024);
        return result;
      };
      const original = await read('');
      for (const change of [
        await read('', 'first amended'),
        await read('', undefined, 'updated'),
        await read('', undefined, undefined, 'revised'),
      ])
        assert.notEqual(change.textComparison.digest, original.textComparison.digest);
      const filtered = await read('notice');
      const amended = await read('notice', undefined, undefined, 'revised');
      assert.equal(filtered.excerpt, amended.excerpt);
      assert.notEqual(filtered.textComparison.digest, amended.textComparison.digest);
      console.log(
        rendered ? 'Rendered' : 'Static',
        original.textComparison.characters,
        'characters,',
        filtered.textComparison.matches,
        'matches',
      );
    }
    assert.equal(browser.contexts().length, 0);
  },
);
