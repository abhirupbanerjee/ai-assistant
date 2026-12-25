import assert from 'node:assert/strict';
import test from 'node:test';
import PDFDocument from 'pdfkit';
import { DOMParser } from '@xmldom/xmldom';
import { extractPdfPages } from '../artifact-preview/validation';
import { checkResearch, bindCountryNotes, specialistSources, presentationSources, prepareExport, statusConflict, textOnlyFallback } from './research-check';
import { storyboard, type Frame } from './storyboard';
import { inspectVisuals } from './visual-review';
import { physicalReferences } from './review-excerpts';
import { reviewBudget } from './reviewer-model';
import { architectureIssues } from './architecture';

const page:Frame = {type:'content',title:'Decision',content:'Approve discovery.'};
test('planner holds only an invalid workflow and preserves following pages',()=>{
  const diagram:Frame = {type:'process',title:'Review',processData:{
    steps:[{number:1,title:'Approve?',kind:'decision'},{number:2,title:'Start'}],
    edges:[{from:1,to:2,label:'Yes'}]}};
  const guard = prepareExport({title:'Demo',slides:[page,diagram,page]},true);
  const plan = guard.build().plan;
  assert.equal(plan.pages.length,3);
  assert.deepEqual([...guard.held.keys()],[1]);
  assert.match(plan.pages[1].content!,/branch outcomes/);
  assert.equal(plan.pages[2].content,page.content);
  assert.throws(()=>prepareExport({title:'One',slides:[diagram]},true).build(),/Missing branches/);
});
test('withhold disputed exhibit content without weakening shared evidence checks',()=>{
  const bad:Frame = {type:'exhibit',title:'Unsupported 450',exhibit:{version:1,blocks:[
    {kind:'statement',text:'450',refs:['x']}] }};
  const input = {title:'Planning',slides:[page,bad,page],evidenceMap:[{id:'x',source:'Report',entity:'A',
    revision:'1',locator:'p1',period:'Q1',scenario:'Trial',status:'illustrative' as const,unit:'cases',value:42,display:'42'}]};
  const guard=prepareExport(input,true);
  assert.doesNotMatch(JSON.stringify(guard.build().plan.pages[1]),/450/);
  assert.equal(guard.held.size,1);
  const figures=[{id:'n',unit:'cases',evidenceId:'x'}];
  assert.equal(prepareExport({...input,figures},true).build().story.figures![0].period,'Q1');
  assert.throws(()=>prepareExport({...input,figures:[{...figures[0],value:45}]},true).build(),/matching evidence/);
});
test('comparison needs evidence and only public results are checked',async()=>{
  const {collect,sources}=presentationSources([]);
  collect(JSON.stringify({results:[{url:'https://example.org/doc/',content:'350,000+ cards distributed'},
    {url:'https://example.org/error',content:'error',success:false},{url:'https://example.org/private?token=abc',content:'private'}]}));
  assert.equal(sources.size,1);
  const comparison:Frame = {title:'Countries',type:'table',tableData:{headers:['Country','Observation'],rows:[['A','One form']]}};
  const checked:string[]=[];
  const result=await checkResearch([comparison,{...page,content:'350,000+ cards targeted',speakerNotes:'https://example.org/doc'},
    {...page,speakerNotes:'https://example.net/not-a-result'}],sources,async url=>{checked.push(url);return 'reachable'});
  assert.deepEqual(checked,['https://example.org/doc']);
  assert.deepEqual([...result.problems.keys()],[0,1]);
  assert.equal(statusConflict('350,000+ cards distributed','350000+ cards distributed'),false);
  const stale=await checkResearch([{...page,speakerNotes:'https://example.org/doc'}],sources,async()=> 'stale');
  assert.match(stale.problems.get(0)!,/unavailable/);
});
test('ten rows balance and physical review references follow pagination',()=>{
  const table:Frame={type:'exhibit',title:'OECD',exhibit:{version:1,blocks:[{kind:'table',
    headers:['Area','Action'],rows:Array.from({length:10},(_,i)=>['A'+i,'B']),highlight:8}]}};
  const {pages}=storyboard({title:'Plan',slides:[table,page]});
  assert.deepEqual(pages.slice(0,2).map(x=>{const b=x.exhibit!.blocks[0];return b.kind==='table' && b.rows.length}),[5,5]);
  assert.equal(physicalReferences('Slides 1 and 2. Check 2027.',pages),'Slides 1–2 and 3. Check 2027.');
  assert.equal(reviewBudget('presentation-review',128000,20000,'fireworks/minimax-m4'),16384);
  assert.equal(reviewBudget('presentation-review',128000,6000,'fireworks/minimax-m4'),6000);
});
test('connected solution graph with concise labels is an architecture diagram',()=>{
  const s:Frame={type:'exhibit',title:'Solution architecture',exhibit:{version:1,blocks:[{kind:'graph',
    nodes:[{id:'a',label:'Portal'},{id:'b',label:'Registry'}],edges:[{from:'a',to:'b'}]}]}};
  assert.deepEqual(architectureIssues('Create a solution architecture editable diagram',[s]),[]);
});
test('PDF paths catch an importer shortcut across text, not a clear elbow',async()=>{
  const pdf=new PDFDocument({size:[400,300]});
  const chunks:Buffer[]=[];
  const done=new Promise<Buffer>(resolve=>pdf.on('data',c=>chunks.push(c)).on('end',()=>resolve(Buffer.concat(chunks))));
  pdf.text('Payments',100,100);
  pdf.moveTo(40,50).lineTo(240,50).lineTo(240,170).stroke();
  pdf.moveTo(42,106).lineTo(202,106).stroke();
  pdf.end();
  const layout=(await extractPdfPages(await done,true))[0].layout!;
  const doc=new DOMParser().parseFromString('<test/>','application/xml');
  const frame={...page,diagram:{wires:[{}]}} as Frame;
  assert.equal(inspectVisuals(doc,frame,400,300,layout).length,1);
});

test('a changed long citation does not get probed or silently accepted', async()=>{
  const {collect,sources}=presentationSources([]);
  const url='https://example.org/guide/long-name-for-data-exchange-guide-5ck5';
  collect(JSON.stringify({results:[{url,content:'Evidence'}]}));
  const pages = ['k','5'].map(last=>({...page,speakerNotes:url.slice(0,-1)+last}));
  const checked:string[]=[];
  const result=await checkResearch(pages,sources,async u=>{checked.push(u);return 'reachable'});
  assert.deepEqual(checked,[url]);
  assert.deepEqual([...result.problems.keys()],[0]);
  assert.match(result.problems.get(0)!, /addresses differ/);
});
test('a no-images brief suppresses optional topic icons',()=>{
  assert.ok(textOnlyFallback('Use illustrative data only, no research and no images.'));
  assert.ok(textOnlyFallback('Text-only slides'));
  assert.equal(textOnlyFallback('No research. Include icons.'),false);
});

test('a software licence needs retrieved project evidence on the same page',async()=>{
  const {collect,sources}=presentationSources([]);
  const url='https://x-road.global/xroad-licence-info';
  const other='https://example.org/x-road-guide';
  collect(JSON.stringify({results:[{url,content:'X-Road uses the MIT licence.'},{url:other,content:'Apache 2.0'}]}));
  const slides:Frame[]=['Apache 2.0','MIT','MIT','MIT'].map((v,i)=>({
    type:'table',title:'Open-source software',speakerNotes:i===2?other:url,
    tableData:{headers:['Candidate','Licence'],rows:[[i===3?'Different':'X-Road',v]]}
  }));
  const r=await checkResearch(slides,sources,async()=> 'reachable');
  assert.deepEqual([...r.problems.keys()],[0,2,3]);
});

test('country notes use only matched specialist retrievals, never an invented or failed source', async () => {
  const evidence = specialistSources();
  const link = 'https://example.org/services';
  const missing = 'https://example.org/failure';
  evidence.collect(JSON.stringify([{ url: link, raw_content: 'Service standard and accessibility.' },
    { url: missing, success: false, content: 'failed' }]));
  evidence.record([{title:'United Kingdom | Service Standard',url:link},
    {title:'Denmark | Portal',url:missing},{title:'Estonia | Portal',url:'https://example.org/invented'}]);
  assert.deepEqual(evidence.bindings(), [['United Kingdom', link]]);
  const table:Frame = { type:'table',title:'Comparisons',
    tableData:{ headers:['Country','Policy'], rows:[['United Kingdom','Service standard']] } };
  const slide = bindCountryNotes(table, evidence.sources, evidence.bindings());
  assert.equal(slide.speakerNotes, 'United Kingdom — ' + link);
  assert.deepEqual(bindCountryNotes(slide, evidence.sources, evidence.bindings()), slide);
  assert.equal((await checkResearch([slide], evidence.sources, async ()=>'reachable')).problems.size, 0);
  const original = { ...table, speakerNotes:'United Kingdom — https://example.org/another' };
  assert.equal(bindCountryNotes(original, evidence.sources, evidence.bindings()), original);
  assert.equal(specialistSources().sources.size, 0);
});
