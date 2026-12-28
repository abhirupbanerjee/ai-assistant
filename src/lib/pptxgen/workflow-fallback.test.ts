import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import { closeBrowser } from '../docgen/html/server-renderer';
import { openPackage, readSlides } from '../projects/office';
import { produce } from './produce';
import { renderMermaidSlides, type DiagramArt } from './mermaid-art';
import sharp from 'sharp';
import { semanticReview } from './semantic-review';
import { plan } from './intent';
import { deckColors } from './palette';
import type { Frame, Story } from './storyboard';
import type { Graph } from './planning';
import { workflowSource } from './workflow-fallback';
import { exportedLimits, retryWorkflow, workflowPages } from './workflow-pages';
import { SlideProblem } from './problem';
after(closeBrowser);

test('sequence guides are lighter than the arrows without changing layout or other diagrams', async () => {
  const sequence = 'sequenceDiagram\nCustomer->>Desk: Request\nDesk-->>Customer: Reply';
  const flow = 'flowchart LR\nA[Request] --> B[Review]';
  const slides: Frame[] = [sequence, flow].map(mermaid => ({ type:'mermaid', title:'Review', mermaid }));
  async function render(styleVersion: Story['styleVersion']) {
    const cache = new Map<string, DiagramArt>();
    await renderMermaidSlides(slides, cache, new AbortController().signal, {title:'Test', slides, styleVersion});
    return cache;
  }
  const original = await render(2), current = await render(3);
  const before = original.get(sequence)!, after = current.get(sequence)!;
  assert.deepEqual([after.width, after.height], [before.width, before.height]);
  assert.equal(after.plottedSource, sequence);
  assert.ok(current.get(flow)!.png.equals(original.get(flow)!.png));
  assert.ok(!after.png.equals(before.png));
  assert.match(after.svg, /stroke-width="0\.9"/);
  assert.match(after.svg, /stroke-width="1\.35"/);
  assert.doesNotMatch(before.svg, /stroke-width="1\.35"/);
  // Both themes retain dark labels. Only the current one uses the pale
  // outline and muted arrows from the original light sequence theme.
  const pixels = await sharp(after.png).removeAlpha().raw().toBuffer();
  for (const rgb of [[148,170,187], [66,88,107], [29,37,47]]) assert.ok(pixels.includes(Buffer.from(rgb)));
});

test('light Mermaid flow and architecture diagrams use pale surfaces and dark labels', async () => {
  const slides: Frame[] = [
    'flowchart LR\nA[Request] --> B[Review]',
    'C4Context\nSystem(a, "Store", "Orders")\nSystem_Ext(b, "Bank", "Payments")\nRel(a, b, "Bills")',
  ].map(mermaid => ({type:'mermaid', title:'Service', mermaid}));
  const cache = new Map<string, DiagramArt>();
  await renderMermaidSlides(slides, cache, new AbortController().signal, {title:'Test', slides});
  assert.equal(cache.size, 2);
  const colors = deckColors({});
  const tint = parseInt(colors.tint, 16), outline = parseInt(colors.outline, 16);
  for (const art of cache.values()) {
    const pixels = await sharp(art.png).removeAlpha().raw().toBuffer();
    // Mermaid blends some flowchart labels with the underlying fill.
    // Measure the rendered mix rather than requiring an exact text RGB.
    let light = 0, border = 0, dark = 0;
    for (let i = 0; i < pixels.length; i += 3) {
      const rgb = pixels.readUIntBE(i, 3);
      if (rgb === tint) light++;
      if (rgb === outline) border++;
      if (Math.max(pixels[i], pixels[i+1], pixels[i+2]) < 90) dark++;
    }
    const area = art.width * art.height;
    assert.ok(light > area * 0.25 && border > 0 && border < area * 0.05);
    assert.ok(dark > area * 0.005 && dark < area * 0.1);
  }
});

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
