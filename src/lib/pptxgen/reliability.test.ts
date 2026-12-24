import assert from 'node:assert/strict';
import test from 'node:test';
import { architectureIssues } from './architecture';
import { authorGroups, type RepairGroup } from './author-repair';
import { checkResearch } from './research-check';
import { produce, type Candidate } from './produce';
import { isolateRepairs } from './repair-validation';
import { workflowFindings, hasReturn, gateContext } from './workflow-consistency';
import { storyboard, type Frame } from './storyboard';
import { critique } from './critic';
import type { Graph } from './planning';

function page(labels: string[], links: [number, number, string?][], speakerNotes?: string): Frame {
  const graph: Graph = {kind:'graph', nodes:labels.map((label,i)=>({label,id:'n'+i})),
    edges:links.map(([a,b,label])=>({from:'n'+a,to:'n'+b,label}))};
  return {type:'exhibit', title:'Solution architecture', speakerNotes, exhibit:{version:1, blocks:[graph]}};
}

test('a connected graph must match the claimed return to both channels, including an indirect path', () => {
  const labels = ['Web','Counter','Tracker','Agency','Notifications'];
  const links: [number,number,string?][] = [[0,2],[1,2],[2,3,'Request and status'],[2,4],[4,0]];
  const notes = 'The agency decision returns to both channels. The agency updates the shared tracker.';
  const p = page(labels, links, notes);
  assert.equal(workflowFindings([p]).length, 3);
  assert.match(storyboard({title:'Service',slides:[p]}).issues.join(' '), /one-way arrow/);
  const corrected = page(labels,[...links,[3,2],[4,1]],notes);
  assert.deepEqual(workflowFindings([corrected]), []);
  const disconnected = page(['A','B','C','D'],[[0,1],[1,0],[2,3]]);
  assert.ok(architectureIssues('Create an editable solution architecture',[disconnected]).length);
});

test('a conditional step needs an actual bypass and a backwards array index proves no return', () => {
  const steps = ['Review','Registry check','Issue permit'].map((title,i)=>({title,number:i+1}));
  const edges = [{from:1,to:2,label:'If needed'},{from:2,to:3}];
  const flow: Frame = {type:'process',title:'Permit workflow',processData:{steps,edges}};
  assert.match(workflowFindings([flow])[0].message,/no bypass/);
  assert.equal(hasReturn({steps,edges:[{from:2,to:1},{from:1,to:3}]}),false);
  assert.equal(hasReturn({steps,edges:[...edges,{from:3,to:1}]}),true);
  const patch = (workflowEdges: unknown) => authorGroups(JSON.stringify({revision:'r',groups:[[{slide:1,workflowEdges}]]}),
    {title:'Deck',slides:[flow]},new Set([1]),new Map(),'r');
  assert.equal(patch([{from:1,to:3}]).length,0);
  assert.equal(patch([...edges,{from:1,to:4}]).length,0);
  assert.equal(patch([...edges,{from:1,to:3,label:'Pay $200'}]).length,0);
  const revised = patch([...edges,{from:1,to:3,label:'Skip'}])[0].frames[0];
  assert.deepEqual(workflowFindings([revised]),[]);
  assert.equal(flow.processData!.edges!.length,2);
  assert.deepEqual(revised.processData!.steps,steps);
});

test('native port congestion and routing order recover editable architecture without hints', async () => {
  const p = page(['Web portal','Assisted counter','Case tracker','Agency system','Registry','Notifications'],
    [[0,2,'Submit'],[1,2,'Intake'],[2,3,'Request'],[3,2,'Decision'],[3,4,'Check'],[2,5,'Update'],[5,0,'Status'],[5,1,'Status']],
    'The agency decision returns to both channels.');
  const q = page(['Web','Counter','Shared intake','Case service','Agency','Notification','Tracker'],
    [[0,2],[1,2],[2,3],[3,4,'Request'],[4,6,'Status'],[6,5],[5,0],[5,1]]);
  const result = await produce({title:'Service',slides:[p,q],maxSlides:2},{allowTextHints:true});
  assert.deepEqual(result.plan.pages.map(s=>s.diagram?.groups.size),[6,7]);
  assert.deepEqual(result.plan.pages.map(s=>s.diagram?.wires.length),[8,8]);
  assert.deepEqual((await critique(result.buffer,result.plan.pages)).issues,[]);
});

test('a failed first group never silently discards valid siblings or separates dependent edits', async () => {
  const groups: RepairGroup[] = [[1,2],[3],[4]].map(slides=>({slides,frames:[],actor:'author',repairs:[]}));
  for (const targeted of [false,true]) {
    const failures: string[] = [];
    const result = await isolateRepairs(groups,async staged => {
      if (staged.some(g=>g.slides.includes(2)))
        throw targeted ? {code:'revision_evidence',slide:2} : Error('bad group');
      return {buffer:Buffer.from(staged.flatMap(g=>g.slides))} as Candidate;
    }, (g, reason)=>failures.push(g.slides.join(',')+' '+reason),()=>true);
    assert.deepEqual(result.candidate!.buffer,Buffer.from([3,4]));
    assert.deepEqual(failures,['1,2 '+(targeted?'revision_evidence':'rebuild_failed')]);
  }
});

test('country evidence follows the country column, with cross-batch gate wording preserved',async()=>{
  const url='https://example.org/service';
  const table: Frame={type:'table', title:'Pilot gates',tableData:{headers:['Service','Country'],rows:[['Permit','Jamaica']]},
    speakerNotes:'Privacy sign-off before Alpha. '+url};
  assert.deepEqual(gateContext([table])[0].gates,['Privacy sign-off before Alpha']);
  for (const country of ['Jamaica','Permit']) {
    const checks=await checkResearch([table],new Map([[url,country]]),async()=>'reachable');
    assert.equal(checks.problems.size,country==='Jamaica'?0:1);
  }
});

test('a third row accommodates long native labels within the slide budget', async () => {
  const labels = ['Citizen authentication','Service discovery','Interoperability gateway','Application registration',
    'Identity verification','Document management','Interdepartmental review','Permit authorisation',
    'Account notification','Decision acknowledgement'];
  const slides = [9,10].map(n => page(labels.slice(0,n), Array.from({length:n-1},(_,i)=>[i,i+1,'Send'])));
  const deck = await produce({title:'Service',slides,maxSlides:2},{allowTextHints:true});
  assert.deepEqual(deck.plan.pages.map(p=>p.diagram?.groups.size),[9,10]);
  assert.deepEqual(deck.plan.pages.map(p=>p.diagram?.wires.length),[8,9]);
  assert.deepEqual((await critique(deck.buffer,deck.plan.pages)).issues,[]);
});

test('a bounded edge change repairs the return path without losing labels or endpoints', () => {
  const slide = page(['Portal','Registry'],[[0,1,'Request and status']]);
  const patch = (edges: unknown) => authorGroups(JSON.stringify({revision:'r',
    groups:[[{slide:1,graphEdges:{block:0,edges}}]]}), {title:'Deck',slides:[slide]},new Set([1]),new Map(),'r');
  const back = {from:'n1', to:'n0',label:'Status'};
  assert.equal(patch([back]).length,0);
  const revised = patch([{from:'n0',to:'n1',label:'Request'},back])[0].frames[0];
  assert.equal(workflowFindings([slide]).length,1);
  assert.deepEqual(workflowFindings([revised]),[]);
  const rework = page(['Complete?','Resubmit if needed','Decision'],[[0,1,'No'],[1,0,'Return'],[0,2,'Yes']]);
  assert.deepEqual(workflowFindings([rework]),[]);
});
