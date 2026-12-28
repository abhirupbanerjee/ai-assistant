import assert from 'node:assert/strict';
import test from 'node:test';
import { alternatives, matchesSubstitution, permitsCaption, visualGaps } from './alternatives';
import { storyboard, type Story, type Frame } from './storyboard';
import { fingerprint, sealReview } from './disposition';
import { produce } from './produce';
import { missingVisual } from './text-hint';
import { openPackage, readSlides } from '../projects/office';
import { critique } from './critic';
import { snapshot, merge, verifyUntouched, type Base } from './revisions';
import { plan } from './intent';
import { DeckWorkspace } from './workspace';
import { semanticReview } from './semantic-review';
import { deckChecks } from '../agent-registry/requirements';
import { releasable } from './policy';
import type { PresentationReview } from '@/types/pptx-gen';

const headings = ['Period', 'Changes'];
const rows = Array.from({length:11}, (_,i) => ['Region '+(i+1),i === 2 ? '' : String(i-1)]);
const chart: Frame = {title:'Change in demand',type:'chart',takeaway:'The figures are estimates.',
  chartData:{chartType:'line',categories:rows.map(r => r[0]),yAxisLabel:'TWh',
    series:[{name:'Annual',values:rows.map((_,i) => (i-1)*0.125)}]},
  speakerNotes:'Source: Illustrative annual data.'};
const table: Frame = {type:'table',title:'Change by region',tableData:{headers:headings,rows},
  speakerNotes:'Source: Illustrative annual data.'};
function fallback(s:Frame,request='',extra:Partial<Story>={}) {
  const story = {title:'Local comparison',slides:[s],request,assessAlternatives:true,...extra};
  return storyboard(story,false,new Set([1])).pages[0];
}
const reference:PresentationReview = {
  passed:false,verified:'draft',digest:fingerprint('example'),pages:1,issues:[],repairs:[],warnings:[],
  manifest:[{page:1,id:'s1',source:1,layout:'table',objects:[],regions:[],rejected:[]}],
};

test('a full two-up chart preserves signed data, zero, units and qualification. Any semantic change invalidates it', () => {
  const page=fallback(chart,'Use a chart or table.');
  assert.equal(page.description,chart.takeaway);
  assert.equal(page.substitution?.required,undefined);
  assert.ok(matchesSubstitution(page));
  assert.equal(page.tableData!.rows[0][1],'-0.125');
  assert.equal(page.tableData!.rows[1][1],'0');
  assert.match(page.tableData!.headers[1],/TWh/);
  for (const mutate of [
    (s:Frame) => {s.tableData!.rows[0][1]='0.125';},
    (s:Frame) => {s.tableData!.rows[1][1]='';},
    (s:Frame) => {s.tableData!.rows.at(-1)![3]='1';},
    (s:Frame) => {s.tableData!.headers[3]='Annual · GWh';},
    (s:Frame) => {delete s.description;},
    (s:Frame) => {delete s.speakerNotes;},
  ]) {
    const copy=structuredClone(page);
    mutate(copy);
    assert.equal(matchesSubstitution(copy),false);
  }
  const blank=fallback(table);
  assert.ok(matchesSubstitution(blank));
  blank.tableData!.rows[2][1]='0';
  assert.equal(matchesSubstitution(blank),false);
});

test('explicit visual requirements survive a revision and optional artwork needs complete supplied text', () => {
  const converted=fallback(chart,'Include two native charts.');
  assert.match(converted.substitution!.required!,/requested chart/);
  assert.match(alternatives({title:'Update',request:'Edit the last slide.',slides:[converted]},
    [converted],reference)[0].blocked!,/requested chart/);
  assert.equal(permitsCaption('A photo is required.'),false);
  const visual:Frame={type:'image',title:'Service desk',imagePrompt:'Private prompt',content:'Help is available at the desk.'};
  const image=(request:string,s=visual)=>missingVisual({title:'Pilot',slides:[s],request,assessAlternatives:true},s);
  assert.equal(image('Prepare the brief.').substitution,undefined);
  assert.equal(image('A photo is required.').substitution,undefined);
  assert.equal(image('Optional photo.',{...visual,content:'More detail '.repeat(900)}).substitution,undefined);
  const allowed=image('Decorative images are optional.');
  assert.ok(matchesSubstitution(allowed));
  assert.doesNotMatch(JSON.stringify(allowed),/Private prompt|unavailable/);
});

test('a protected table needs the exact retrieved grid, title and public reference on every revision', () => {
  const source='https://example.org/annual';
  const data={...table,speakerNotes:'Source: '+source};
  const passage=[table.title,...[headings,...rows].map(r=>r.join(' | '))].join('\n');
  const story={title:'Review',slides:[data],protectHintNotes:true,fallbackSources:new Map([[0,[passage]]]),
    fallbackReferences:new Map([[0,source]])};
  const page=fallback(data,'',story);
  assert.equal(page.evidence,source);
  assert.ok(page.substitution?.sourceDigest);
  assert.equal(page.speakerNotes,undefined);
  assert.equal(alternatives(story,[page],reference)[0].blocked,undefined);
  assert.match(alternatives({...story,fallbackSources:new Map()},[page],reference)[0].blocked!,/source/);
  const unsupported=fallback(data,'',{...story,fallbackSources:new Map([[0,[passage.replace('Region 7','Region Z')]]])});
  assert.equal(unsupported.substitution,undefined);
  assert.doesNotMatch(JSON.stringify(unsupported),/Region 7/);
});

test('real PPTX export validates directions and labels, and rejects a changed owner or mandatory diagram', async () => {
  const original:Frame={type:'swimlane',title:'Review workflow',swimlaneData:{lanes:['Applicant','Board'],
    steps:[{number:1,title:'Apply',lane:'Applicant'},{number:2,title:'Ready?',kind:'decision',lane:'Board'},
      {number:3,title:'Finish',lane:'Applicant'}],edges:[{from:1,to:2},{from:2,to:1,label:'Return'},{from:2,to:3,label:'Yes'}]}};
  const page=fallback(original);
  const {buffer,review}=await produce({title:'Service',slides:[page]}, {allowTextHints:true});
  const intent=plan({title:'Service',slides:[original]},[]);
  const visible=readSlides(buffer,true);
  const check=(source:Frame)=>semanticReview(buffer,visible,review,[source],intent,'');
  review.finalReview={status:'passed',model:'fixture',digest:review.digest!,pages:1,reviewedPages:1,
    checkedPages:[1],acceptedAlternatives:[1],calls:1,tokens:0,elapsedMs:1,corrections:[]};
  assert.deepEqual(check(original),[]);
  const reversed=structuredClone(original);
  reversed.swimlaneData!.edges![1].to=3;
  assert.ok(check(reversed).length);
  const changed=structuredClone(original);
  changed.swimlaneData!.steps[1].lane='Applicant';
  assert.ok(check(changed).length);
  assert.ok(deckChecks(['workflow'],visible,review,[original]).issues.length);
  const zip=openPackage(buffer);
  const path='ppt/slides/slide1.xml';
  zip.updateFile(path,Buffer.from(zip.readAsText(path).replace('Board','Agency')));
  const invalid=await critique(zip.toBuffer(),[page]);
  assert.match(invalid.issues.join(' '),/Table cells changed/);
  assert.equal(releasable(review,review.digest),false);
});

test('a verified replacement remains in history and Markdown after leaving the exception list',async()=>{
  const page=fallback(table);
  const final:Frame={type:'content',title:'Conclusion',content:'Review the register.'};
  const deck={title:'Regions',slides:[table,final]};
  const output=await produce({...deck,slides:[page,final]},{allowTextHints:true});
  const review=output.review;
  sealReview(review,output.buffer);
  // Simulate the exception-free receipt after an independent review. The
  // review-agent tests separately check when a page can leave that list.
  review.receipt!.exceptions=[];
  const saved=snapshot(deck,deck.slides,plan(deck,[]),review,[],output.buffer,false,[],[page]);
  assert.ok(saved);
  const workspace=new DeckWorkspace('',[]);
  workspace.bind(saved.scenes);
  const recovery=workspace.intents()[0].recovery;
  assert.equal(recovery?.substitution?.expected,page.substitution?.expected);
  workspace.close();
  const base:Base={label:{} as Base['label'],data:saved,bytes:output.buffer,indices:[1],structural:false,task:'Edit slide 2'};
  const edit=merge(base,{title:deck.title,slides:[{...final,title:'Next steps'}]});
  const slides=edit.deck.slides.map((s,i)=>i ? s : {...s,revisionGuide:true,substitution:recovery?.substitution});
  const revised=await produce({...edit.deck,slides},{allowTextHints:true});
  verifyUntouched(base,revised.buffer,edit.ids);
  const replace=merge({...base,indices:[0],task:'Replace slide 1'},{title:deck.title,slides:[final]});
  assert.equal(replace.scenes[0].recovery,undefined);
});

test('an editable table cannot substitute for a chart or a diagram count', () => {
  const pages=[fallback(chart)];
  assert.equal(visualGaps('Include two native charts and one diagram.',pages,reference).length,2);
  assert.deepEqual(visualGaps('Use one chart or table, and up to two diagrams.',pages,reference),[]);
});
