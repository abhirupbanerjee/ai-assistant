import test from 'node:test';
import assert from 'node:assert/strict';
import { storyboard, type Frame } from './storyboard';
import { generatePptx } from './pptx-builder';
import { produce } from './produce';
import { deckResearch } from './turn';
import { numericalConcerns } from './editorial';
import { reviewDecision, type Claim } from './decision';
import { exportFailure } from './delivery';
import { validateInventory, type Evidence } from './planning';

const request = 'Create a 10-slide PowerPoint for a fictional theatre. Use illustrative data.';
const ten = (): Frame[] => Array.from({ length: 10 }, (_, i) => ({
  type: 'content', title: 'Trial ' + i, content: 'Confirm the handoff.',
}));
const claim: Claim = { label: 'Eligible returns', period: 'Trial', unit: 'seats', status: 'observed', value: 40 };

test('Astra and Opus need explicit example provenance on the page and in the brief', () => {
  const page: Frame = { type: 'content', title: 'Trial totals', content: '40 seats',
    speakerNotes: 'All rows are fictional.', claims: [claim] };
  const review = (task: string) => reviewDecision({ title: 'Trial', slides: [page], request: task }, [page]).issues;
  assert.deepEqual(review(request), []);
  for (const task of ['', 'Use illustrative data.', request + ' Compare with actual results.', request + ' Use the attached document.'])
    assert.match(review(task).join(), /Missing source/);
  page.speakerNotes = '';
  assert.match(review(request).join(), /Missing source/);
  page.title = 'Illustrative results';
  assert.deepEqual(review(request), []);
  page.claims!.push({ ...claim, value: 41 });
  assert.match(review(request).join(), /Conflicting/);
});

test('Sol rounds percentage ratios in display units without accepting incorrect math', () => {
  for (const [a,b,value,decimals] of [[16,24,67,0],[19,29,65.5,1],[30,40,75,0]]) {
    const ratio: Claim = { ...claim, status: 'calculated', unit: '%', operation: 'ratio', inputs: [a,b], value };
    const page: Frame = { type: 'content', title: 'Illustrative results', content: value+'%', claims: [ratio] };
    const review = () => reviewDecision({title:'Trial',request,slides:[page]},[page]).issues;
    assert.deepEqual(review(), []);
    ratio.decimals = decimals;
    assert.deepEqual(review(), []);
    ratio.value = value + 1;
    assert.match(review().join(), /Calculation disagrees/);
    ratio.value = value;
    ratio.inputs = [a,0];
    assert.match(review().join(), /divisor/);
    ratio.inputs = [a,b];
    ratio.unit = 'ratio';
    ratio.value = a/b;
    ratio.decimals = 6;
    assert.deepEqual(review(), []);
  }
});

test('a rounded evidence display cannot hide an incorrect raw ratio', () => {
  const a: Evidence = {id:'a',entity:'trial',source:'Ledger',revision:'v1',scenario:'example',period:'week',
    unit:'seats',locator:'A1',status:'illustrative',value:16,display:'16'};
  const b: Evidence = {...a,id:'b',value:24,display:'24'};
  const ratio: Evidence = {...a,id:'c',status:'calculated',unit:'ratio',operation:'ratio',inputs:['a','b'],
    value:16/24,display:'67%'};
  const check = () => validateInventory({title:'Trial',slides:[],evidenceMap:[a,b,ratio]});
  assert.equal(check().length,3);
  ratio.display = '68%';
  assert.throws(check,/Display disagrees/);
  ratio.display = '67%';
  ratio.value = 0.67;
  assert.throws(check,/Incorrect calculation/);
});

test('DeepSeek grid pagination keeps short items and the exact ten pages, including on reflow', async () => {
  for (const count of [4,5,6,8]) {
    const slides = ten();
    const items = Array.from({length:count},(_,i)=>({icon:'owner',title:'Owner '+i,desc:'Check the queue.'}));
    slides[3] = {type:'icon-grid',title:'Trial tasks',description:'Responsibilities',iconGridData:{items}};
    const story = {title:'Trial',slides,request};
    for (const compact of [false,true]) {
      const plan = storyboard(story,compact);
      assert.equal(plan.pages.length,10);
      assert.deepEqual(plan.pages[3].iconGridData!.items.map(i=>i.title),items.map(i=>i.title));
    }
    const deck = await produce(story);
    assert.deepEqual(deck.review.issues.filter(i=>!i.includes('Render service disabled')),[]);
    if (count > 4) {
      items[0].desc = 'Keep all figures and citations '.repeat(20);
      assert.throws(()=>storyboard(story),/pagination.*4 \(icon-grid\)/);
    }
  }
});

test('DeepSeek uses the available graph height before asking to rewrite the workflow', async () => {
  const slides=ten();
  slides[2]={type:'process',title:'Route the offer',processData:{
    steps:[{number:1,title:'Register',description:'Check availability and confirm that a new booking can be issued before the performance starts. Confirm the chosen payment method and record the time of the new offer.'},
      {number:2,title:'Offer'}, {number:3,title:'Issue'}],
    edges:[{from:1,to:2},{from:2,to:3}],
  }};
  const frame = storyboard({title:'Example',request,slides}).pages[2];
  assert.ok(frame.diagram!.groups.get('Step 1')!.h > 1.08);
  assert.equal(frame.diagram!.wires.length,2);
  const deck=await produce({title:'Example',request,slides});
  assert.deepEqual(deck.review.issues.filter(i=>!i.includes('Render service disabled')),[]);
});

test('Kimi accepts omitted or textual v1 only, with actionable diagnostics for other versions', () => {
  for (const version of [undefined, '1', 1, 2, 'latest']) {
    const slides=ten();
    slides[3]={type:'exhibit',title:'Test',exhibit:{version:version as 1,blocks:[{kind:'statement',text:'Keep all figures.'}]}};
    const check=()=>storyboard({title:'Example',slides,request});
    if (version===2 || version==='latest') assert.throws(check,/Slide 4.*version.*number 1/);
    else assert.equal(check().pages[3].exhibit!.version,1);
  }
});

test('Gemini fallback can repair one graph without re-emitting the nine unaffected slides',async()=>{
  const slides=ten();
  const graph = {kind:'graph' as const,nodes:[{id:'a',label:'Transfer?',role:'decision' as const},
    {id:'b',label:'Issue'},{id:'c',label:'Release'}],
    edges:[{from:'a',to:'b',label:'Yes'}]};
  slides[2]={type:'exhibit',title:'Transfer',exhibit:{version:1,blocks:[graph]}};
  const turn=deckResearch();
  await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides}),async raw=>{
    try {storyboard(JSON.parse(raw));} catch(error){return JSON.stringify(exportFailure(error,'plan','ref',false));}
    throw Error('Expected missing outcome');
  });
  graph.edges.push({from:'a',to:'c',label:'No'});
  const response=await turn.run('pptx_gen',JSON.stringify({title:'Other',slides:[slides[2]]}),async raw=>{
    assert.deepEqual(JSON.parse(raw),{title:'Trial',slides});
    const result=await produce({...JSON.parse(raw),request});
    assert.equal(result.plan.pages[2].diagram!.wires.length,2);
    return '{"success":true}';
  });
  assert.equal(JSON.parse(response).success,true);
});

test('MiniMax and Kimi layout edits cannot overwrite figures or notes when reflowing originals',async()=>{
  const slides=ten();
  slides[1]={type:'exhibit',title:'Results',speakerNotes:'Ledger 2026',exhibit:{version:1,blocks:[
    {kind:'table',headers:['Quantity','Amount'],rows:[['28','£672']]},
    {kind:'statement',text:'Discuss the totals.'}
  ]}};
  const turn=deckResearch();
  await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides}),async()=>JSON.stringify({
    success:false,stage:'render',errorCode:'SLIDE_LAYOUT',slide:2,retryable:true,requestId:'test'}));
  const response=await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides:[
    {...slides[1],speakerNotes:'Changed 2025',content:'£999'}
  ]}),async raw=>{
    const sent=JSON.parse(raw);
    assert.equal(sent.slides.length,10);
    assert.equal(sent.slides[1].exhibit.blocks.length,1);
    assert.deepEqual(sent.slides[1].exhibit.blocks[0],slides[1].exhibit!.blocks[0]);
    assert.equal(sent.slides[1].speakerNotes,'Ledger 2026\nDiscuss the totals.');
    assert.doesNotMatch(raw,/999|Changed/);
    const built=await produce({...sent,request});
    assert.equal(built.plan.pages.length,10);
    return '{"success":true}';
  });
  assert.equal(JSON.parse(response).success,true);
});

test('GLM and Flash numerical review concerns stay distinct from style feedback',()=>{
  const slides=ten();
  slides[4].content='Fixed price at 60% of £40.';
  slides[8].content='28 seats. Gross £1,120.';
  slides[1]={type:'chart',title:'Illustrative example',chartData:{chartType:'bar',categories:['Empty','Returned','Filled'],
    series:[{name:'Before',values:[18,12,0]},{name:'After',values:[18,0,10]}]}};
  const issues=numericalConcerns(slides,[
    'Slide 9 revenue contradicts slide 5 pricing: 28 seats at 60% of £40 is £672, not £1,120.',
    "Slide 2: chart maths don't balance — 12 seats returned but only 10 filled.",
    'Slide 2 arithmetic error: 555 and 777.', 'Slide 5 has too much text.', 'Slide 23 contradicts slide 5.',
  ]);
  assert.equal(issues.length,2);
  assert.match(issues[0],/revenue/);
  assert.match(issues[1],/chart maths/);
});

test('MiniMax receives both authored slide numbers for a single multi-page repair', async () => {
  const slides=ten();
  for (const index of [0,1]) {
    slides[index] = { type:'exhibit', title:'Trial '+index, exhibit:{
      version:1, required:[index ? 'Confidential phrase B' : 'Confidential phrase A'],
      blocks:[{kind:'table',headers:['Show','Count'],rows:[['A','10']]}],
    }};
  }
  const turn=deckResearch();
  const first=await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides}),async raw=>{
    try { await generatePptx({...JSON.parse(raw),request}); }
    catch(error) { return JSON.stringify(exportFailure(error,'render','ref',false)); }
    throw Error('Expected a visibility failure.');
  });
  assert.deepEqual(JSON.parse(first).affected,[1,2]);
  assert.doesNotMatch(first,/Confidential/);
  for (const i of [0,1]) slides[i].description=slides[i].exhibit!.required![0];
  const result=await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides}),async raw=>{
    const fixed=await generatePptx({...JSON.parse(raw),request});
    assert.equal(fixed.slideCount,10);
    return '{"success":true}';
  });
  assert.equal(JSON.parse(result).success,true);
});

test('a graph that exceeds the horizontal label area may use the vertical layout with all detail intact', async()=>{
  const slides=ten();
  const detail='Check the queue before moving to the next available customer. '.repeat(9);
  slides[3]={type:'exhibit',title:'Follow up',exhibit:{version:1,blocks:[{
    kind:'graph',nodes:[{id:'a',label:'Return',detail},{id:'b',label:'Contact'}],edges:[{from:'a',to:'b'}]
  }]}};
  const {plan,review}=await produce({title:'Test',slides,request});
  const diagram=plan.pages[3].diagram!;
  assert.ok(diagram.groups.get('Step 2')!.y>diagram.groups.get('Step 1')!.y);
  assert.equal(diagram.wires.length,1);
  assert.deepEqual(review.issues.filter(i=>!i.includes('Render service disabled')),[]);
});

test('a one-slide correction cannot swap row values or change the targeted slide',async()=>{
  const slides=ten();
  slides[3]={type:'table',title:'Staff time',tableData:{headers:['Person','Minutes'],rows:[['A','15'],['B','25']]}};
  for (const title of ['Staff time','Trial 2']) {
    const turn=deckResearch();
    await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides}),async()=>JSON.stringify({
      success:false,stage:'render',errorCode:'SLIDE_LAYOUT',slide:4,retryable:true,requestId:'test'}));
    const candidate={...slides[3],title,tableData:{headers:['Person','Minutes'],rows:[['A','25'],['B','15']]}};
    const result=await turn.run('pptx_gen',JSON.stringify({title:'Trial',slides:[candidate]}),async()=>assert.fail());
    assert.equal(JSON.parse(result).errorCode,'REPAIR_REJECTED');
  }
});
