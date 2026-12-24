import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { browserView, parseDiagramOffline } from './render';

const ready = Boolean(process.env.PLAYWRIGHT_BROWSERS_PATH) || existsSync(chromium.executablePath());

test(
  'offline Mermaid parser distinguishes syntax defects, forbidden directives and a valid diagram',
  { skip: !ready },
  async () => {
    const valid =
      'flowchart TD\n A[Returned seat] --> B{Accepted?}\n B -->|Yes| C[Confirm]\n B -->|No| D[Next patron]';
    assert.equal(await parseDiagramOffline(valid), null);
    assert.match(
      (await parseDiagramOffline('flowchart TD\n A --> B[Unclosed')) ?? '',
      /parse error|syntax error|expecting/i,
    );
    await assert.rejects(parseDiagramOffline(valid + '\nclick A "https://example.invalid/"'));
    const view = await browserView(Buffer.from(valid), true, AbortSignal.timeout(20000));
    assert.ok(view.images.length);
    assert.match(view.text, /Next patron/);
    const html = await browserView(
      Buffer.from('<main>Note</main><script>document.body.innerText="Bad"</script>'),
      false,
      AbortSignal.timeout(20000),
    );
    assert.equal(html.images.length, 2);
    assert.equal(html.text.trim(), 'Note');
  },
);

test('offline HTML review distinguishes fitted and clipped diagrams', { skip: !ready }, async () => {
  const view = await browserView(
    Buffer.from(
      '<main>Preview</main>' +
        '<div class="diagram-svg-container"><svg width="80" height="60"></svg></div>' +
        '<div class="diagram-svg-container" style="height:20px;overflow:hidden"><svg width="80" height="60"></svg></div>',
    ),
    false,
    AbortSignal.timeout(20000),
  );
  assert.deepEqual(
    view.diagramViews?.map((v) => [v.width, v.figures, v.clipped]),
    [
      [1280, 2, [2]],
      [390, 2, [2]],
    ],
  );
  assert.ok(view.issues.some((issue) => issue.includes('clipped')));
});
