// Local integration test. Real PowerPoint/PDF and Mermaid rendering, no paid providers.
const assert = require('node:assert/strict');
const { render, root } = require('./test-presentation-quality.cjs');
const { produce } = require('../src/lib/pptxgen/produce');
const { restoredDiagrams } = require('../src/lib/pptxgen/diagram-choice');
const { deckSummary } = require('../src/lib/pptxgen/turn');
const { openPackage, readSlides } = require('../src/lib/projects/office');
const { closeBrowser } = require('../src/lib/docgen/html/server-renderer');
const { semanticReview } = require('../src/lib/pptxgen/semantic-review');
const { sealReview } = require('../src/lib/pptxgen/disposition');
const { deckChecks } = require('../src/lib/agent-registry/requirements');
const { plan } = require('../src/lib/pptxgen/intent');

const graph = {kind:'graph',nodes:['Public portal','Case router','Agency system'].map((label,i)=>({id:'n'+i,label,role:'task'})),
  edges:[{from:'n0',to:'n1',label:'Submit'},{from:'n1',to:'n2',label:'Route'}]};
const slide = {type:'exhibit',title:'Proposed service architecture',speakerNotes:'Illustrative proposal.',
  exhibit:{version:1,role:'diagram',blocks:[graph]}};
const title = 'Service design';
async function run(name,preference,expected,{rejectImage=false,disabled=false,request=''}={}) {
  const slides = [{...slide, diagramPreference:preference}];
  const actual = [];
  let generations = 0, sample;
  const out = await produce({title,slides,visualRecovery:true,request},{
    allowTextHints:true,
    convert:async b=>{
      const zip = openPackage(b);
      if (zip.readAsText('ppt/slides/slide1.xml').includes('Mermaid diagram'))
        sample = zip.getEntries().find(e=>/^ppt\/media\/.*\.png$/.test(e.entryName))?.getData();
      return render(name+'-'+actual.length,b);
    },
    reviewer:{
      autoCorrect:true,diagramImageBudget:disabled ? 0 : 1,
      diagramImage:async prompt=>{
        generations++;
        assert.match(prompt,/Case router/);
        assert.ok(sample);
        return sample;
      },
      resolve:async()=>({id:'fixture',maxInputTokens:64000,maxOutputTokens:4096}),
      complete:async(_,input)=>{
        assert.equal(input.images.length,1);
        const mode = ['vector','image','table'].find(m=>input.data.includes('"workflowFallback":"'+m+'"')) ?? 'native';
        actual.push(mode);
        if (mode==='image') assert.match(input.data,/expectedDiagram/);
        const issues = actual.length >= expected.length ? [] : [rejectImage && mode==='image' ?
          {page:1,kind:'accuracy',message:'The diagram introduced an extra agency.'} :
          {page:1,kind:'format',message:'Diagram arrows overlap and labels are unreadable.'}];
        const acceptedAlternatives = !issues.length && input.system.includes('For alternatives on physical pages 1,')
          ? [1] : [];
        return {content:JSON.stringify({checkedPages:[1],issues,acceptedAlternatives,edits:[]}),tokens_used:10};
      },
    },
  });
  console.log(name,actual,out.review.issues);
  assert.deepEqual(actual,expected);
  assert.equal(generations,expected.includes('image')?1:0);
  assert.equal(out.plan.pages[0].workflowFallback ?? 'native',expected.at(-1));
  assert.equal(out.review.finalReview.status,'passed');
  if (['table','vector'].includes(expected.at(-1))) assert.deepEqual(out.review.finalReview.acceptedAlternatives,[1]);
  assert.deepEqual(out.revisedSlides[0].exhibit.blocks[0].edges,graph.edges);
  const xml = openPackage(out.buffer).readAsText('ppt/slides/slide1.xml');
  const widths = Array.from(xml.matchAll(/<a:ext cx="(\d+)"/g),m=>Number(m[1]));
  if (out.plan.pages[0].workflowFallback)
    assert.ok(Math.max(...widths) > 0.85*12192000, 'Header should span the widescreen canvas');
  sealReview(out.review,out.buffer);
  // The tool and replayed receipts deliberately omit the internal manifest.
  const message = deckSummary({document:{digest:out.review.digest,slideCount:1},review:{...out.review,manifest:undefined}});
  if (expected.at(-1)==='table') assert.match(message,/editable table/);
  if (expected.at(-1)==='image') {
    assert.match(message,/generated image/);
    const coverage = review => deckChecks(['architecture'],readSlides(out.buffer,true),review,slides);
    assert.deepEqual(coverage(out.review).issues,[]);
    assert.ok(coverage({...out.review,finalReview:undefined}).issues.length);
    const layouts=[[1,'image']];
    const images=restoredDiagrams({bytes:out.buffer,data:{scenes:[{id:'a'}],pages:['a']}},layouts);
    assert.ok(images.get(1).length);
    const moved=restoredDiagrams({bytes:out.buffer,data:{scenes:[{id:'a'}],pages:['a']}},[[2,'image']],['new','a']);
    assert.deepEqual(moved.get(2),images.get(1));
    const next=await produce({title,slides,workflowLayouts:layouts,revisionPageCount:1,diagramImages:images},{allowTextHints:true});
    assert.ok(openPackage(next.buffer).readAsText('ppt/notesSlides/notesSlide1.xml').includes('Diagram source'));
    const scenes=plan({title,slides},[]);
    const check=review=>semanticReview(out.buffer,readSlides(out.buffer),review,slides,scenes,'');
    assert.deepEqual(check(out.review),[]);
    assert.ok(check({...out.review,finalReview:undefined}).length);
  }
}
async function main(){
  console.log(root);
  await run('native-clean','native',['native']);
  await run('vector-first','mermaid',['vector','native']);
  await run('native-first','native',['native','vector']);
  await run('illustration','native',['native','vector','image']);
  await run('descriptors','native',['native','vector','image','table'],{rejectImage:true});
  await run('disabled','native',['native','vector','table'],{disabled:true});
  await run('editable','mermaid',['native'],{request:'Use editable shapes only'});
  console.log('Diagram rendering checks passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(closeBrowser);
