import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateDocx } from './docx-builder';
import { generateMd } from './md-builder';
import { DEFAULT_BRANDING } from './branding';
import { openPackage } from '../projects/office';

const brief = {
  branding: DEFAULT_BRANDING,
  title: 'Last Call',
  content:
    '# Last Call\n\n#### Operating steps\n1. Verify returns\n2. Offer in order\n\n###### **Totals**\nSeats returned: 60',
};
async function xml(content: string, coverPage = false) {
  const { buffer } = await generateDocx({ ...brief, content, coverPage });
  return openPackage(buffer).readAsText('word/document.xml');
}
test('ordinary Word briefs flow below one title with native headings and no markup', async () => {
  const doc = await xml(brief.content);
  assert.doesNotMatch(doc, /pageBreakBefore|####|\*\*/);
  assert.equal(doc.match(/Last Call/g)?.length, 1);
  assert.equal(doc.match(/w:pStyle w:val="Heading3"/g)?.length, 2);
  assert.match(doc, /w:numPr/);
  const md = await generateMd(brief);
  assert.equal(md.buffer.toString().match(/^# Last Call$/gm)?.length, 1);
});
test('explicit cover and standalone breaks are native, deduplicated and preserve code', async () => {
  const doc = await xml('\\pagebreak\n\\newpage\n## Summary\nA\n<!-- pagebreak -->\nB\n\\pagebreak', true);
  assert.equal(doc.match(/w:pageBreakBefore/g)?.length, 2);
  assert.doesNotMatch(doc, /pagebreak|newpage/);
  assert.match(await xml('```\n\\pagebreak\n```'), /pagebreak/);
  assert.equal((await xml('Staff briefing', true)).match(/w:pageBreakBefore/g)?.length, 1);
});
