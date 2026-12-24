import test from 'node:test';
import assert from 'node:assert/strict';
import Zip from 'adm-zip';
import { pcmToWav } from '../../audio/pcm-to-wav';
import { runPipeline, type PipelineInput } from '../../site-gen/pipeline/orchestrator';
import { parseContent } from './parsing/content-parser';
import { prepareDashboard } from './parsing/dashboard';
import { markdownToHtml } from './markdown/markdown-to-html';

const block = (name: string, value: unknown) => ['```' + name, JSON.stringify(value), '```'].join('\n');
test('dashboard keeps numeric KPIs, percentages and categorical Chart.js data', () => {
  const metrics = Object.entries({ Received: 120, Completed: 90, Pending: 30, Rate: '75%' });
  const segments = parseContent(block('kpi', metrics.map(([label, value]) => ({label, value}))) +
    '\n' + block('chart', {type: 'bar', data: {labels: ['A','B'], datasets: [{label: 'Count', data: [120,90]}]}}));
  prepareDashboard(segments, 'Four KPI tiles and a bar chart');
  assert.deepEqual(segments.flatMap(s => s.type === 'kpi' ? [s.config.value] : []), ['120','90','30','75%']);
  assert.deepEqual(segments.find(s => s.type === 'chart')?.config.data,
    [{Category: 'A', Count: 120}, {Category: 'B', Count: 90}]);
  assert.throws(() => prepareDashboard(segments, '5 KPIs'), /Incomplete dashboard/);
});

test('table fallback preserves zeros and rejects missing charts and invalid blocks', () => {
  const rows = parseContent('|Received|Pending|\n|---|---|\n|90|0|');
  prepareDashboard(rows, 'two KPIs');
  assert.deepEqual(rows.flatMap(s => s.type === 'kpi' ? [s.config.value] : []), ['90','0']);
  const notes = parseContent('## Notes\n\nRender responsively: stack rows.\n\nCivil extracts.');
  prepareDashboard(notes);
  assert.deepEqual(notes.flatMap(s => s.type === 'markdown' ? [s.content.trim()] : []), ['Civil extracts.']);
  assert.throws(() => prepareDashboard(rows, 'a bar chart'), /Incomplete dashboard/);
  assert.throws(() => prepareDashboard(parseContent(block('chart', {type: 'bar'}))), /Invalid dashboard/);
});

test('blank fields and column positions survive HTML export', () => {
  const html = markdownToHtml('|Owner|Date|Team|\n|---|---|---|\n|____||______|');
  assert.match(html, /class="table-scroll"/);
  assert.match(html.replaceAll('&#95;', '_'), /<td>____<\/td><td><\/td><td>______<\/td>/);
});

test('finalized WAV counts PCM bytes and includes padding only in RIFF size', async () => {
  const data = Buffer.alloc(701326, 4);
  const wav = await pcmToWav(data);
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.readUInt32LE(40), data.length);
  assert.deepEqual(wav.subarray(44), data);
  const odd = await pcmToWav(Buffer.alloc(3), {sampleRate: 8000, channels: 1, bitDepth: 8});
  assert.equal(odd.length, 48);
  assert.equal(odd.readUInt32LE(40), 3);
  await assert.rejects(pcmToWav(Buffer.alloc(3)), /frame length/);
});

test('site archive contains real, escaped copy and rejects placeholders', async () => {
  const input: PipelineInput = {
    siteName: 'Suriname', requirement: 'Civil extracts. Received 120 requests.', explicitPages: ['Home', 'FAQ'],
    config: {defaultTheme: 'company', maxPagesPerSite: 5} as PipelineInput['config'],
    pageContent: [{title: 'Home', paragraphs: ['120 applications <pilot>']},
      {title: 'FAQ', paragraphs: ['How many are complete? 90 applications.']}],
  };
  const zip = new Zip((await runPipeline(input)).zipBuffer);
  const html = (file: string) => zip.getEntries().find(e => e.name === file)?.getData().toString() ?? '';
  assert.match(html('index.html'), /120 applications &lt;pilot&gt;/);
  assert.match(html('faq.html'), /90 applications/);
  assert.doesNotMatch(html('faq.html'), /generated as a placeholder/i);
  await assert.rejects(runPipeline({...input, pageContent: undefined, requirement: 'Lorem ipsum'}), /final page copy/);
  await assert.rejects(runPipeline({...input, explicitPages: ['Home','../FAQ']}), /Invalid page name/);
});
