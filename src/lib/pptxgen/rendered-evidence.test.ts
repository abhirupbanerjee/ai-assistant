import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint } from './disposition';
import { captureRender, verifiedRender, hasLabel, citationVerified } from './rendered-evidence';
import type { PresentationReview } from '@/types/pptx-gen';
import { produce } from './produce';
import { semanticReview } from './semantic-review';
import { readSlides } from '../projects/office';
import { plan } from './intent';

test('only a matching preview can supply native chart labels missing from the slide XML', async () => {
  const story = {
    title: 'Example',
    slides: [{
      type: 'chart' as const, title:'Causes of delay',
      speakerNotes: 'Notes alone must not pass.',
      chartData: { chartType: 'bar' as const, categories:['Files','Address errors','Other'],
        series: [{ name: 'cases', values: [54,29,17] }], showValues:true },
    }],
  };
  const deck = await produce(story);
  const { buffer, review } = deck;
  const pages = readSlides(buffer,true);
  const intent = plan(story, []);
  const scan = (value:string) => {
    intent[0].visible = [value];
    return semanticReview(buffer, pages, review, story.slides, intent, '').join(' ');
  };
  assert.match(scan('29'), /"29"/);
  const pdf = Buffer.from('preview');
  const r = review as PresentationReview;
  r.production!.pdfDigest = fingerprint(pdf);
  captureRender(buffer,pdf,[{pageNumber:1,text:'Address errors 54 29 117'}]);
  assert.equal(scan('29'),'');
  assert.equal(scan('Address errors'),'');
  assert.match(scan('17'), /"17"/);
  assert.match(scan('Notes alone'), /"Notes alone"/);
  r.production!.pdfDigest = fingerprint('wrong preview');
  assert.match(scan('29'), /"29"/);
  r.production!.pdfDigest = fingerprint(pdf);
  r.digest = fingerprint('wrong export');
  assert.deepEqual(verifiedRender(buffer, r), []);
});

test('a partial number and a different sign cannot meet an evidence requirement', () => {
  for (const s of ['129', '-29', '29.5', '1,290', '−29', '0.29']) assert.equal(hasLabel(s,'29'),false);
  assert.ok(hasLabel('29 cases', '29'));
});

test('on-slide citation resolution requires the actual quote on the assigned physical slide', () => {
  const finding = {issue:'Preliminary data check · Slide 1: The source field is empty.'};
  const quote = 'Visible citation: "East Wharf brief, item 1"';
  const pages = ['Illustrative example', 'Source: East Wharf brief, item 1'];
  assert.equal(citationVerified(finding,"Page 1's source label and speaker notes now both cite the illustrative East Wharf brief, item 1.",[1],pages),false);
  assert.equal(citationVerified(finding,quote,[1,2],pages),false);
  assert.equal(citationVerified(finding,'Visible citation: "Illustrative example"',[1],pages),false);
  assert.equal(citationVerified({...finding,page:2},quote,[1],pages),false);
  assert.equal(citationVerified({...finding,page:2},quote,[2],pages),true);
  assert.equal(citationVerified({page:1,issue:'Incorrect total'},'Sum is 100',[1],[]),true);
});
