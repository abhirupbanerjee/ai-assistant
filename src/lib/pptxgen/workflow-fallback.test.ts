import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import { closeBrowser } from '../docgen/html/server-renderer';
import { openPackage, readSlides } from '../projects/office';
import { produce } from './produce';
import { semanticReview } from './semantic-review';
import { plan } from './intent';
import type { Frame, Story } from './storyboard';
import type { Graph } from './planning';
import { workflowSource } from './workflow-fallback';
import { exportedLimits, retryWorkflow, workflowPages } from './workflow-pages';
import { SlideProblem } from './problem';
after(closeBrowser);

function sample(): Graph {
  const labels=['Public edge','Private app zone','Restricted data','GOV-grid','Agency zone'];
  const edges:[number,number,string][]=[
    [0,1,'Filtered request'],[1,0,'Allowed response'],[1,2,'Write'],[2,1,'Read'],
    [1,3,'Connector request'],[3,1,'Status'],[3,4,'Approved traffic'],[4,3,'Reply'],
  ];
  return {kind:'graph', nodes: labels.map((label,i)=>({id:'n'+i,label,role:'task'})),
    edges:edges.map(([a,b,label])=>({from:'n'+a,to:'n'+b,label}))};
}
function story():Story {
  return { title:'Proposed workflows', slides:[{type:'exhibit',title:'Proposed deployment zones',
    speakerNotes:'Illustration only.',exhibit:{version:1,blocks:[sample()]}}]};
}
test('preserve the original graph and verify the rendered Mermaid, notes and revision mapping',async()=>{
  const input=story();
  const r=await produce(input,{allowTextHints:true});
  assert.equal(r.plan.pages[0].workflowFallback,'vector');
  const zip=openPackage(r.buffer);
  assert.match(zip.readAsText('ppt/slides/slide1.xml'),/svgBlip/);
  assert.ok(zip.getEntries().some(e=>e.entryName.endsWith('.png')));
  assert.match(zip.readAsText('ppt/notesSlides/notesSlide1.xml'),/Mermaid source/);
  assert.equal(r.review.issues.some(i=>i.includes('Missing source evidence')),false);
  assert.equal(r.revisedSlides?.[0].type,'exhibit');
  const visible=readSlides(r.buffer);
  const scenes=plan({title:input.title,slides:input.slides},[]);
  assert.deepEqual(semanticReview(r.buffer,visible,r.review,input.slides,scenes,''),[]);
  assert.ok(semanticReview(r.buffer,visible,{...r.review,digest:'wrong'},input.slides,scenes,'').length);
  const altered=story();
  (altered.slides[0].exhibit!.blocks[0] as Graph).edges[0].label='Incorrect';
  assert.ok(semanticReview(r.buffer,visible,r.review,altered.slides,scenes,'').length);
  const next=await produce({...story(),revisionPageCount:1,workflowLayouts:[[1,'vector']]},{allowTextHints:true});
  assert.equal(next.plan.pages[0].mermaid,r.plan.pages[0].mermaid);
});
test('an editable brief permits AI-selected Mermaid and the automatic vector retry', async () => {
  const request = 'Include editable PowerPoint charts and flowcharts, Mermaid diagrams and a validation workflow.';
  const s = story();
  s.request = request;
  s.visualRecovery = true;
  s.slides[0].diagramPreference = 'mermaid';
  const chosen = await produce(s, {allowTextHints: true});
  assert.equal(chosen.plan.pages[0].workflowFallback, 'vector');
  assert.match(openPackage(chosen.buffer).readAsText('ppt/notesSlides/notesSlide1.xml'), /Mermaid source/);
  const retry = story();
  retry.request = 'Make editable PowerPoint slides';
  retry.alternates = new Map();
  assert.equal(retryWorkflow(retry, [1], new Map(), new Set(), new SlideProblem('SLIDE_LAYOUT', 1, 'geometry', 'layout')), true);
  assert.equal(retry.alternates.get(1), 'vector');
});

test('preserve editable-only, protected and invalid diagrams',()=>{
  const g=sample();
  g.nodes[0].label='A"]\nclick C "link"';
  assert.doesNotMatch(workflowSource(g,'LR')!,/\nclick/);
  g.edges[0].from='absent';
  assert.equal(workflowSource(g,'TB'),undefined);
  for (const request of ['Use only editable connectors','No Mermaid','Use native shapes','Editable-only slides','Do not use Mermaid']) {
    const s=story();
    s.request=request;
    s.alternates=new Map();
    assert.equal(retryWorkflow(s,[1],new Map(),new Set(),new SlideProblem('SLIDE_LAYOUT',1,'geometry','layout')),false);
    assert.notEqual(s.alternates.get(1),'vector');
  }
  const s=story();
  s.alternates=new Map();
  s.slides[0].revisionGuide=true;
  assert.equal(retryWorkflow(s,[1],new Map(),new Set(),new Error()),false);
});
test('editable table keeps each directional exchange and label in its own row',async()=>{
  const input=story();
  const r=await produce({...input,revisionPageCount:1,workflowLayouts:[[1,'table']]},{allowTextHints:true});
  assert.equal(r.plan.pages[0].tableData?.rows.length,8);
  assert.deepEqual(semanticReview(r.buffer,readSlides(r.buffer),r.review,input.slides,plan({title:input.title,slides:input.slides},[]),''),[]);
});
test('short partitions omit the index and preserve destinations, old revisions keep the index',()=>{
  const g:Graph={kind:'graph',nodes:Array.from({length:8},(_,i)=>({id:'n'+i,label:'Step '+(i+1)})),
    edges:Array.from({length:7},(_,i)=>({from:'n'+i,to:'n'+(i+1)}))};
  const frame:Frame={type:'exhibit',title:'Processing',sourceIndex:0,exhibit:{version:1,blocks:[g]}};
  const pages=workflowPages(frame,5,7)!;
  assert.equal(pages.length,2);
  assert.deepEqual([...pages[0].workflowPart!.destinations!.values()],[8]);
  assert.deepEqual(exportedLimits(pages),[[1,5]]);
  assert.equal(workflowPages(frame,5,7,true)?.length,3);
});

test('a correction loop keeps every step, owner and handoff on one native page', async () => {
  const lanes = ['Applicant','Platform','Agency'];
  const steps = ['Submit application','Record and route','Evidence complete?','Record decision',
    'Post decision','Read outcome','Show missing items','Correct same case'];
  const edges:[number,number,string?][] = [[1,2],[2,3],[3,4,'Yes'],[4,5],[5,6],[3,7,'No'],[7,8],[8,2,'Resubmit']];
  const frame:Frame = { type:'swimlane',title:'Return incomplete applications for correction',swimlaneData:{
    lanes,
    steps:steps.map((title,i)=>({title,number:i+1,lane:lanes[[0,1,2,2,1,0,1,0][i]],kind:i===2?'decision':'task'})),
    edges:edges.map(([from,to,label])=>({from,to,label})),
  }};
  const r=await produce({title:'Service design',slides:[frame]},{allowTextHints:true});
  assert.equal(r.plan.pages.length,1);
  assert.equal(r.plan.pages[0].diagram?.wires.length,edges.length);
  assert.equal(r.review.manifest?.[0].objects.filter(o => o.kind==='connector').length,8);
  const text=readSlides(r.buffer)[0].text.replace(/\s+/g,' ');
  for (const value of [...lanes,...steps,'Yes','No','Resubmit']) assert.ok(text.includes(value),value);
});

test('generated illustrations exclude exact data, sensitive material and decision logic',async()=>{
  const { illustrationPrompt } = await import('./diagram-choice');
  const s = story();
  s.slides[0].title = 'Proposed infrastructure architecture';
  const g = sample();
  const prompt = illustrationPrompt(s,1,g);
  assert.match(prompt ?? '',/Connector request/);
  assert.doesNotMatch(prompt ?? '',/Illustration only/);
  for (const request of ['Use editable shapes', 'No AI-generated images', 'Confidential brief', 'Without images'])
    assert.equal(illustrationPrompt({...s,request},1,g),undefined);
  assert.equal(illustrationPrompt({...s,protectHintNotes:true},1,g),undefined);
  for (const title of ['Financial architecture', 'Ecosystem costs $4m', 'Comparison', 'Proposed workflow'])
    assert.equal(illustrationPrompt({...s,slides:[{...s.slides[0],title}]},1,g),undefined);
  g.nodes[0].role='decision';
  assert.equal(illustrationPrompt(s,1,g),undefined);
});
