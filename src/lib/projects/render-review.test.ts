import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { pilot } from './pilot';
import { projectStory } from './deck';
import { produce } from '../pptxgen/produce';
import { evaluateRender } from './render-review';

test('imported project diagrams get the same geometry checks as a supplied plan', async () => {
  const solution = pilot();
  const screenshot = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: 'white' },
  }).jpeg().toBuffer();
  // An incomplete PDF must still be rejected, with no spurious layout failures.
  const doc = new PDFDocument({ size: [720, 405] });
  const chunks: Buffer[] = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.text('Incomplete preview');
  doc.end();
  await finished;
  const pdf = Buffer.concat(chunks);
  for (const purpose of ['pitch', 'solution'] as const) {
    const story = projectStory(solution, 'Book', 'Revision', screenshot, purpose);
    const { buffer, plan } = await produce(story);
    assert.ok(plan.pages.some(page => page.diagram));
    const args = [solution, buffer, pdf, 'Book', 'Revision', purpose] as const;
    const original = await evaluateRender(...args, plan.pages);
    const imported = await evaluateRender(...args);
    assert.equal(imported.passed, false);
    assert.ok(imported.issues.includes('Slide count changed.'));
    assert.deepEqual(imported.issues, original.issues);
  }
});
