// Synthetic browser traffic only. Both pages run in one isolated tab.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {buildSync}=require('esbuild');
async function smoke() {
  const bundle=buildSync({stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import Dev from './src/app/(workspace)/dev/page';
    import Champ from './src/app/(workspace)/champ/page';
    createRoot(document.body).render(location.pathname==='/dev'?<Dev/>:<Champ/>);
  `,loader:'tsx',resolveDir:process.cwd()},bundle:true,jsx:'automatic',write:false,
    tsconfig:'tsconfig.json',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:840}});
    page.setDefaultTimeout(5000);
    const errors=[],actions=[];
    page.on('pageerror',e=>errors.push(e.message));
    const now=new Date().toISOString(),run='11111111-1111-4111-8111-111111111111';
    const target={site:'site',slug:'news',name:'News',url:'https://news.example.test/',step:0,path:'index.html',revision:'live',pin:'bound'};
    const inspection={checked:2,skipped:1,issues:[{line:3,href:'/missing.html'}],destinations:['/news.html']};
    const report={id:run,brief:{objective:'News health',output:'report',mode:'health'},coverage:'complete',expires:now,
      sources:[{at:now,evidence:{url:target.url,status:'ok',depth:0}}]};
    const data={state:'review',choices:[target],objective:'News health',remaining:8,rate:4,canRepair:true};
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      const respond=json=>route.fulfill({json});
      if (url.origin!=='https://app.test') {errors.push(url.origin);return route.abort();}
      if (url.pathname==='/api/dev') return respond({context:'user',changes:true,websites:true,sites:[]});
      if (url.pathname==='/api/champ') return respond(url.searchParams.has('report')?report:{
        enabled:true,handoffs:true,context:'user',threads:[],bindings:[],responsibilities:[],activity:[
          {id:run,state:'completed',thread_id:'chat',coverage:'complete',created_at:now,objective:'News health',handoff:data.state==='review'?null:data.state},
        ]});
      if (url.pathname==='/api/champ/handoff') {
        const body=req.postDataJSON();
        actions.push(body);
        if (body.action==='assign') Object.assign(data,{target,choices:undefined,state:'assigned'});
        if (body.action==='inspect') Object.assign(data,{inspection,state:'inspected',findings:1});
        if (body.action==='preview') data.proposal={remaining:0,ticket:'secret',snapshot:{path:'index.html',pages:['index.html'],
          html:'<main>New</main><script>parent.attacked=true</script>',styles:{},assets:{},revision:'draft'}};
        if (body.action==='save') Object.assign(data,{inspection:undefined,proposal:undefined,draft:'draft',state:'draft',
          smoke:'not_run',events:[{event:'handoff_draft',at:now}]});
        if (body.action==='verify') Object.assign(data,{state:'verifying',verification:{state:'completed',status:'ok',at:now,cents:4}});
        return respond(data);
      }
      if (!['/champ','/dev'].includes(url.pathname)) errors.push(url.pathname);
      return route.fulfill({contentType:'text/html',body:'<body></body>'});
    });
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    const render=()=>page.addScriptTag({content:bundle});
    await page.goto('https://app.test/champ?report='+run);
    await render();
    await click('Review Dev handoff');
    assert.deepEqual(actions.map(a=>a.action),['status']);
    await click('Approve Dev handoff');
    await page.getByText('Investigate in Dev').click();
    await page.waitForURL('**/dev?handoff='+run);
    await render();
    await click('Inspect navigation');
    await page.getByLabel('Replace with an existing page or section').selectOption('/news.html');
    await click('Preview link repair');
    await page.getByText('Static link check passed',{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.attacked),undefined);
    await click('Save private repair');
    await page.getByText('Private revision saved').waitFor();
    assert.equal(await page.getByText('Approve Champ verification').count(),0);
    assert.match(await page.getByText('Review in Websites').getAttribute('href'),/revision=draft/);
    Object.assign(data,{state:'published',smoke:'passed',target:{...target,pin:'released'}});
    await page.getByText('Return to Champ report').click();
    await page.waitForURL('**/champ?report='+run);
    await render();
    await click('Approve Champ verification');
    await page.getByText(/Published page readable/).waitFor();
    assert.deepEqual(actions.filter(a=>a.action!=='status'),[
      {run,action:'assign',approved:true,pin:'bound'},{run,action:'inspect'},
      {run,action:'preview',issue:0,destination:'/news.html'},
      {run,action:'save',issue:0,destination:'/news.html',approved:true,ticket:'secret'},
      {run,action:'verify',approved:true,pin:'released'},
    ]);
    assert.deepEqual(errors,[]);
    console.log('Champ → Dev → Champ navigation, preview, decisions and activity passed');
  } finally {await browser.close();}
}
smoke().catch(error=>{console.error(error);process.exitCode=1;});
