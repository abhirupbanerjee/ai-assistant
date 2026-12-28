import assert from 'node:assert/strict';
import test from 'node:test';
import { deserialize, serialize } from 'node:v8';
import { initialDraft, type PrivateDraft } from './private-draft';
import { produce } from './produce';
import type { Story } from './storyboard';
import { fingerprint, sealReview } from './disposition';
import { presentationCheck } from './turn';
import { publicKey, presentationSources } from './research-check';

const input: Story = {title: 'Demand', slides: [{type: 'title', title: 'Electricity sales'}]};

test('a retry restores only the same pre-review export and artwork, never stale or damaged bytes', async () => {
  const data = new Map<string, string>();
  const store: PrivateDraft = {
    read: async id => data.get(id),
    write: async (id, value) => { data.set(id, value); },
    clear: async () => data.clear(),
  };
  const source = await produce(input);
  source.pdf = Buffer.from('render for the exported bytes');
  source.review.production!.pdfDigest = fingerprint(source.pdf);
  source.review.checks!.render = 'passed';
  const media = {drawings: new Map(), images: new Map([[1, Buffer.from('original image')]])};
  let builds = 0;
  const build = async () => { builds++; return source; };
  await initialDraft(input, store, build, media);
  const restored = {drawings: new Map(), images: new Map()};
  const copy = await initialDraft(input, store, build, restored);
  assert.equal(builds, 1);
  assert.deepEqual(copy.buffer, source.buffer);
  assert.deepEqual(restored.images, media.images);
  await initialDraft({...input, title:'Different edition'}, store, build);
  assert.equal(builds, 2);
  const key = [...data.keys()][0];
  for (const field of ['buffer','pdf']) {
    const entry = deserialize(Buffer.from(data.get(key)!, 'base64'));
    entry.candidate[field] = Buffer.from('changed bytes');
    data.set(key, serialize(entry).toString('base64'));
    assert.equal(await initialDraft(input, store, build, media), source);
  }
  assert.equal(builds, 4);
  await store.clear();
  assert.equal(await initialDraft(input, {...store,write:async () => { throw Error('offline'); }}, build), source);
  assert.equal(await initialDraft(input, {...store,read:async () => { throw Error('offline'); }}, build), source);
  assert.equal(builds, 6);
});

test('reattachment never displays a receipt for other bytes or a retry without editable history', async () => {
  const {review,buffer} = await produce(input);
  const record = sealReview(review, buffer);
  const digest = fingerprint(buffer);
  const shown = presentationCheck(record, {digest,revisionAvailable:true});
  assert.equal(shown.revisable, true);
  const partial = {...record, receipt:{...record.receipt!, blockers:null as unknown as string[]}};
  assert.equal(presentationCheck(partial, {digest}).disposition, 'Verification incomplete');
  assert.equal(shown.disposition, record.receipt?.disposition);
  assert.equal(presentationCheck(record, {digest}).revisable, false);
  for (const r of [record, undefined]) {
    const changed = presentationCheck(r, {digest:fingerprint('new version'),revisionAvailable:true});
    assert.equal(changed.verified, false);
    assert.equal(changed.disposition, 'Verification incomplete');
    assert.equal(changed.coverage, undefined);
    assert.equal(changed.revisable, undefined);
  }
});

test('observed public table IDs remain distinct while signed, private and ambiguous links stay excluded', () => {
  const table = 'https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_1_01';
  const seen = presentationSources([]);
  seen.collect(JSON.stringify({results:[{url:table,content:'Net generation'}]}));
  assert.equal(seen.sources.get(publicKey(table)!), 'Net generation');
  assert.equal(seen.sources.has(publicKey(table + 'a')!), false);
  for (const extra of ['&t=other','&T=other','&token=a','&q=a','&year=1%202','&sig=foo','&id=']) {
    assert.equal(publicKey(table + extra), undefined);
  }
  assert.equal(publicKey('https://example.local/table?id=1'), undefined);
});

test('an unverified table or chart stays editable with a red footer alongside navigation and the existing source', async () => {
  const { prepareExport } = await import('./research-check');
  const { critique } = await import('./critic');
  const { openPackage } = await import('../projects/office');
  const { dataNotice, noticeColor } = await import('./data-warning');
  const table = {headers:['Region','Demand'],rows:[['West','42'],['North','0']]};
  for (const dark of [false,true]) {
    const source: Story = {
      title:'Supply', theme:dark?'dark':'light', footer:'For internal use only',
      slides:[
        {type:'table', title:'Demand', tableData:table, jump:{label:'Review',slide:2}},
        {type:'exhibit', title:'Change', exhibit:{version:1, blocks:[{kind:'chart',chartType:'bar',
          categories:['North','West'],series:[{name:'Annual change',values:[-3,4]}]}]},jump:{label:'Return',slide:1}},
        {type:'content',title:'Close',content:'Unchanged'},
      ],
    };
    const prepared = prepareExport(source,true);
    prepared.build();
    assert.ok(prepared.flagData(0));
    assert.ok(prepared.flagData(1));
    const result = await produce(prepared.build().story);
    const record = sealReview(result.review, result.buffer);
    assert.deepEqual(record.dataWarnings,[1,2]);
    assert.equal(record.receipt?.disposition,'Draft');
    assert.deepEqual(record.receipt?.evidencePages,[1,2]);
    const zip = openPackage(result.buffer);
    assert.deepEqual((await critique(result.buffer,result.plan.pages)).issues,[]);
    for (const page of [1,2]) {
      const xml = zip.readAsText('ppt/slides/slide'+page+'.xml');
      assert.ok(xml.includes(dataNotice));
      assert.ok(xml.includes(noticeColor(dark)));
      assert.match(xml,/For internal use only/);
      assert.match(xml,/Navigation/);
      assert.match(xml,page===1?/<a:tbl>/:/<c:chart /);
    }
    assert.ok(!zip.readAsText('ppt/slides/slide3.xml').includes(dataNotice));
  }
});
