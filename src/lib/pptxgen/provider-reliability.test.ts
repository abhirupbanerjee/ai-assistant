import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleGenAI } from '@google/genai';
import { pptxGenTool, validatePresentationArguments } from '../tools/pptx-gen';
import { convertToolsToGemini } from '../llm/providers/gemini';
import { decodeGeminiDeck } from '../llm/providers/gemini-schema';
import { deckResearch, directDeckRequest, illustrativeOnly } from './turn';
import { diagramConcerns } from './editorial';
import { storyboard, type Frame } from './storyboard';
import { exportFailure } from './delivery';
import { reviewDecision } from './decision';
import { produce } from './produce';

test('Gemini SDK sends the slide schema without unsupported nested keywords or mutating other providers', async t => {
  const original = JSON.stringify(pptxGenTool.definition);
  const tools = convertToolsToGemini([pptxGenTool.definition])!;
  const client = new GoogleGenAI({ apiKey: 'offline-test' });
  let body = '';
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    body = String(init.body);
    return new Response('{"candidates":[]}', {headers:{'Content-Type':'application/json'}});
  });
  await client.models.generateContent({ model: 'gemini-test', contents: 'Test', config: { tools } });
  const declaration = JSON.parse(body).tools[0].functionDeclarations[0];
  assert.equal(declaration.name, 'pptx_gen');
  assert.equal(declaration.parameters, undefined);
  const payload = JSON.stringify(declaration.parametersJsonSchema);
  assert.doesNotMatch(payload, /"(const|exclusiveMinimum)":/);
  assert.ok(payload.length < 1000);
  assert.deepEqual(declaration.parametersJsonSchema.required, ['title','slidesJson']);
  const slide = {type:'exhibit', title:'Test', exhibit:{version:1, blocks:[{kind:'statement',text:'Hello'}]}};
  const args = {title:'Trial', slidesJson:[JSON.stringify(slide)], optionsJson:'{"theme":"light","palette":["#483A86","#AD5914"]}'};
  const decoded = decodeGeminiDeck(args);
  assert.deepEqual(decoded, {title:'Trial', theme:'light', palette:['#483A86','#AD5914'], slides:[slide]});
  validatePresentationArguments(decoded);
  assert.throws(() => decodeGeminiDeck({...args, optionsJson:'{"slides":[]}'}));
  assert.throws(() => decodeGeminiDeck({...args, slidesJson:['{']}));
  assert.throws(() => validatePresentationArguments(decodeGeminiDeck({...args,slidesJson:['{}']})));
  assert.match(original, /"const":/);
  assert.equal(JSON.stringify(pptxGenTool.definition), original);
});

const title: Frame = { type: 'title', title: 'Example' };
const failureFor = (slide: unknown) => {
  try { storyboard({title:'Test', slides:[title, slide as Frame]}); }
  catch (error) { return exportFailure(error, 'render', 'ref', false); }
  throw Error('Expected a failure');
};
test('GLM validation reports authored paths without echoing slide data', () => {
  assert.throws(() => validatePresentationArguments({title:'Test', slides:[
    title, {type:'chart', title:'Example', chartData:{chartType:'bar', categories:['A'], series:[{name:'Secret', values:[null]}]}}
  ]}), /Slide 2.*chartData.series\[0\].values\[0\]/);
  const cases = [
    {kind:'table', headers:['A','B'], rows:[['secret']]},
    {kind:'chart', chartType:'bar', categories:['A','B'], series:[{name:'secret', values:[2]}]},
    {kind:'steps', items:[{detail:'secret'}]},
  ];
  for (const [i, block] of cases.entries()) {
    const result = failureFor({type:'exhibit', title:'Example', exhibit:{version:1, blocks:[block]}});
    assert.equal(result.errorCode, 'INVALID_INPUT');
    assert.equal(result.stage, 'plan');
    assert.equal(result.slide, 2);
    assert.equal(result.retryable, true);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
    assert.match(result.object, [/table/, /chart/, /items\[0\].label/][i]);
  }
  assert.equal(exportFailure(Error('Unavailable'), 'render', 'ref', false).retryable, false);
  assert.equal(exportFailure(Error('Invalid table'), 'register', 'ref', false).errorCode, 'WRITE_UNCONFIRMED');
});

test('DeepSeek and Kimi tables fit ten slides or report expanded source pages without losing data', async () => {
  const rows = Array.from({length:5}, (_, i) => ['SubscriptionholdersOnlinePortal', String(i + 1), 'A', 'B', 'C']);
  const table = { headers:['Audience', 'Total', 'A', 'B', 'C'], rows };
  const slides: Frame[] = Array.from({length:10}, (_, i) => ({type:'content', title:'Topic ' + i, content:'Example'}));
  slides[2] = {type:'table', title:'Inventory', tableData:table};
  const story = {title:'Test', slides, request:'Exactly 10 slides'};
  const {pages} = storyboard(story);
  assert.equal(pages.length, 10);
  assert.deepEqual(pages[2].tableData?.rows, rows);
  assert.ok(pages[2].tableData!.columnWidths![0] > 1.8);
  slides[2] = {type:'exhibit', title:'Inventory', exhibit:{version:1, blocks:[{kind:'table', ...table}]}};
  const deck = await produce(story);
  assert.equal(deck.plan.pages.length, 10);
  assert.deepEqual(deck.plan.pages[2].exhibit?.blocks[0].kind, 'table');
  slides[2] = {type:'table', title:'Inventory', tableData:{...table, rows:[...rows,...rows]}};
  assert.throws(() => storyboard(story), e => {
    const result = exportFailure(e, 'render', 'ref', false);
    assert.equal(result.errorCode, 'SLIDE_LAYOUT');
    assert.match(result.error, /10 pages.*3 \(table\)/);
    assert.equal(result.slide, 3);
    return true;
  });
});

test('one correction protects the original data, deck and other slides', async () => {
  const original = {slides:[title, {title:'A long label', content:'£42'}], evidenceMap:[{id:'ref'}]};
  for (const [i, candidate] of [
    {...original, slides:[{title:'Changed'}, original.slides[1]]},
    {evidenceMap:original.evidenceMap, slides:original.slides},
    {...original, slides:[title, {title:'Short', content:'£43'}]},
    {...original, slides:[title, {title:'Short', content:'£42'}]},
  ].entries()) {
    const turn = deckResearch();
    let calls = 0;
    const invoke = async () => JSON.stringify(++calls === 1 ? {success:false, requestId:'r', stage:'render',
      errorCode:'SLIDE_LAYOUT', slide:2, retryable:true} : {success:true});
    await turn.run('pptx_gen', JSON.stringify(original), invoke);
    const result = JSON.parse(await turn.run('pptx_gen', JSON.stringify(candidate), invoke));
    assert.equal(result.success, i === 3);
    assert.equal(calls, i === 3 ? 2 : 1);
  }
});

test('fictional briefs, negated swimlanes and the trial pricing guardrails', () => {
  const brief = 'Create a 10-slide PowerPoint about a fictional theatre. Use illustrative data.';
  assert.ok(illustrativeOnly(brief));
  assert.ok(!illustrativeOnly(brief + ' Cite real benchmarks.'));
  assert.deepEqual(diagramConcerns([], 'Avoid vertical swimlanes.'), []);
  assert.ok(diagramConcerns([], 'Avoid tables. Include swimlanes.').length);
  const slides: Frame[] = [
    {type:'chart', title:'Prices', chartData:{chartType:'bar', categories:['Full price','Offer price'],
      series:[{name:'Illustrative seat price', values:[42,25]}]}},
    {type:'content', title:'Revenue per trial', content:'Average across the four shows'},
    {type:'content', title:'Policy', speakerNotes:'Cap Last Call discounts at 40% off.'},
  ];
  const check = () => reviewDecision({title:'Example', slides}, slides).issues.join(' ');
  assert.match(check(), /40.48%/);
  assert.match(check(), /trial total/);
  slides[0].chartData!.series[0].values[1] = 25.2;
  assert.doesNotMatch(check(), /discount/);
});

test('direct requests distinguish file generation from advice and outlines', () => {
  assert.ok(directDeckRequest('Create a 10-slide PowerPoint for a fictional theatre. Use illustrative data.'));
  for (const task of ['How do I design slides?', 'Create an outline for a presentation', 'Make a slide deck outline',
    'Review this PPTX', 'Generate a presentation outline only']) assert.ok(!directDeckRequest(task));
});

test('repair merges only the affected authored slide and rejects new figures', async () => {
  const prior = {title: 'Show', slides: [title, {title:'Long heading', content:'$23'}]};
  for (const content of ['$23', '$23 and $99']) {
    const turn = deckResearch();
    let forwarded;
    await turn.run('pptx_gen', JSON.stringify(prior), async () => JSON.stringify({
      success:false, requestId:'r', stage:'render', errorCode:'SLIDE_LAYOUT', slide:2, retryable:true,
    }));
    const result = await turn.run('pptx_gen', JSON.stringify({
      title:'Drift', slides:[{title:'Drift'}, {title:'Short',content}],
    }), async raw => { forwarded = JSON.parse(raw); return '{"success":true}'; });
    if (content === '$23') assert.deepEqual(forwarded, {...prior, slides:[title, {title:'Short', content}]});
    else {
      assert.equal(forwarded, undefined);
      assert.equal(JSON.parse(result).errorCode, 'REPAIR_REJECTED');
    }
  }
});

test('Astra graph errors identify the original slide and field without echoing authored text', async () => {
  for (const branch of [true, false]) {
    const slides: Frame[] = Array.from({length:10}, (_,i) => ({type:'content', title:'Topic '+i, content:'Example'}));
    slides[3] = {type:'exhibit', title:'Exchange', exhibit:{version:1, blocks:[{
      kind:'graph', direction:'right', nodes:[{id:'a',label:'Return',detail:branch ? undefined : 'Private return of a seat to the box office. '.repeat(16)},
        {id:'b',label:'Issue ticket'}],
      edges:[{from:'a',to:'b',label:branch ? 'Private payment and seat transfer have both been confirmed by staff' : undefined}],
    }]}};
    if (!branch) {
      const result=await produce({title:'Test',slides});
      assert.equal(result.plan.pages.length,10);
      assert.match(result.plan.pages[3].speakerNotes!,/Private return of a seat/);
      assert.equal(result.plan.pages[3].diagram!.wires.length,1);
      // Required visible details must still reject a layout that cannot fit.
      slides[3].exhibit!.required=['Private return of a seat'];
    }
    await assert.rejects(produce({title:'Test', slides}), error => {
      const result = exportFailure(error, 'render', 'ref', false);
      assert.equal(result.errorCode, 'SLIDE_LAYOUT');
      assert.equal(result.slide, 4);
      assert.equal(result.retryable, true);
      assert.match(result.object, branch ? /edges\[0\].label/ : /nodes\[0\].detail/);
      assert.doesNotMatch(JSON.stringify(result), /Private/);
      return true;
    });
  }
});

test('Sol, Kimi and Sonnet reflow dense trial diagrams and tables on the authored pages', async () => {
  const slides: Frame[] = Array.from({length:10}, (_, i) => ({type:'exhibit',title:'Topic '+i,
    exhibit:{version:1,blocks:[{kind:'statement',text:'Check the trial'}]}}));
  const labels = ['Receive return','Check queue','Send offer','Take payment','Withdraw ticket','Issue ticket','Scan seat','Reconcile'];
  const nodes = labels.map((label,i) => ({id:String(i),label}));
  const edges = nodes.slice(1).map((n,i)=>({from:String(i),to:n.id,label:'OK'}));
  const table = {kind:'table' as const, headers:['Performance','Returned','Contacted','Confirmed','Reissued','Admission'],
    rows:['Thursday','Friday','Saturday','Sunday','Total'].map((name,i)=>[name,...(i===4?[40,34,30,26,22]:[10,i+7,i+6,i+5,i+4]).map(String)])};
  slides[2].exhibit!.blocks = [{kind:'graph',nodes,edges}];
  slides[3].exhibit!.blocks = [{kind:'graph',nodes:nodes.slice(0,2),edges:[{...edges[0],label:'Payment confirmed before cutoff'}]}];
  slides[7].exhibit!.blocks = [{kind:'statement',text:'Count scans once.'},table];
  for (const s of slides) { s.description = 'Illustrative'; s.exhibit!.callout = 'Review with the team.'; }
  const original = structuredClone(slides);
  const {plan,review} = await produce({title:'Trial',slides,request:'Exactly 10 slides',
    brief:{mode:'live',audience:'Team',purpose:'walkthrough',decision:'Continue'}});
  assert.deepEqual(slides,original);
  assert.equal(plan.pages.length,10);
  assert.equal(plan.pages[2].diagram!.wires.length,7);
  assert.ok(plan.pages[2].placement!.rejected.length);
  assert.ok(plan.pages[3].diagram!.wires[0].labelBox!.h > 0.21);
  assert.deepEqual((plan.pages[7].exhibit!.blocks[1] as typeof table).rows,table.rows);
  assert.ok(plan.pages[7].placement!.regions[1].w > 8);
  assert.deepEqual(review.issues.filter(i=>!i.includes('Render service disabled')),[]);
});

test('layout-only repairs can omit notes and evidence but cannot replace them or add figures', async () => {
  const turn = deckResearch();
  const prior = {title:'Trial',slides:[{title:'Verify results', content:'30 seats',speakerNotes:'40 returns',evidence:'Ledger 2026'}]};
  await turn.run('pptx_gen',JSON.stringify(prior),async()=>JSON.stringify({success:false,stage:'render',
    errorCode:'SLIDE_LAYOUT',slide:1,retryable:true,requestId:'test'}));
  const next = {title:'Trial', slides:[{title:'Results',content:'30 seats'}]};
  const result = await turn.run('pptx_gen',JSON.stringify(next),async raw=>{
    assert.deepEqual(JSON.parse(raw).slides[0],{...prior.slides[0],title:'Results'});
    return '{"success":true}';
  });
  assert.equal(JSON.parse(result).success, true);
});

test('a render retry keeps a six-row results table on slide 8 when the user requires ten slides', () => {
  const slides:Frame[] = Array.from({length:10},(_,i)=>({type:'content',title:'Subject '+i,content:'Test'}));
  const rows = Array.from({length:6},(_,i)=>['Record '+i,String(i)]);
  slides[7] = {type:'exhibit',title:'Trial results',exhibit:{version:1,blocks:[{kind:'table',headers:['Item','Count'],rows}]}};
  const result = storyboard({title:'Trial',slides,request:'Exactly 10 slides'},true);
  assert.equal(result.pages.length,10);
  const table = result.pages[7].exhibit!.blocks[0];
  assert.ok(table.kind==='table');
  assert.deepEqual(table.rows,rows);
});
