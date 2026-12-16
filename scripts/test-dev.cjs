// Exercise the actual UI with synthetic projects. All traffic stays in this fixture.
const {buildSync}=require('esbuild');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');

async function smoke() {
  const script=buildSync({stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import Admin from './src/components/admin/LoadTestConfig';
    import Dev from './src/app/(workspace)/dev/page';
    import WorkspaceNav from './src/components/layout/WorkspaceNav';
    createRoot(document.body).render(location.pathname==='/chat'?<WorkspaceNav pathname="/chat"/>:location.pathname==='/admin'?<Admin config={{allowedDomains:['qa.example.test']}} onChange={()=>{}} disabled={false}/>:<Dev/>);
  `,loader:'tsx',resolveDir:process.cwd()},bundle:true,jsx:'automatic',write:false,
    tsconfig:'tsconfig.json',define:{'process.env':'{}','process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:1360,height:850}});
    page.setDefaultTimeout(5000);
    const errors=[],requests=[],audits=[],load=[];
    let stale=false,session=null;
    const actions=[],changes=[],websites=[];
    const saved={site:'demo',slug:'studio',version:9,revision:'fixture-new'};
    page.on('pageerror',e=>errors.push(e.message));
    const head='a'.repeat(40),base='b'.repeat(40),targetTip='c'.repeat(40);
    const overview={head,base,version:8,name:'News',title:'Draft compared with live',hidden:1,pulls:[],
      checks:{items:[{name:'Preview',status:'failed'}]},
      files:[{path:'index.html',size:40,readable:true,change:'modified'},{path:'logo.jpg',size:10,readable:false,change:'unchanged'}]};
    const detail={head,base,path:'index.html',previous:'<p>Before</p>',current:'<p>Updated</p>\n<script>window.attacked=true</script>',
      notes:[{message:'Page layout',side:'head',line:1}],review:[{message:'Confirm layout',side:'base',line:1}]};
    await page.route('**/*',async route=>{
      const req=route.request();
      const path=new URL(req.url()).pathname;
      const respond=json=>route.fulfill({json});
      if (path==='/api/task-runs') return respond({dev:true,champ:false,available:false,unread:0});
      if (path==='/api/dev/environments') {
        if (req.method()==='GET') return respond({context:'owner',desktop:true,cloud:true,session});
        const operation=req.postDataJSON();
        actions.push(operation);
        if (operation.action==='start') {
          session={id:'desktop',state:'pairing',expires:new Date().toISOString()};
          return respond({code:'a'.repeat(64)});
        }
        if (operation.action==='confirm') session={...session,state:'ready',online:true};
        if (operation.action==='request') session={...session,state:'queued'};
        if (operation.action==='disconnect') session=null;
        if (operation.action==='cloud') return respond({status:'passed'});
        return respond({ok:true});
      }
      if (path==='/api/dev/websites') {
        const body=req.postDataJSON();
        websites.push(body);
        return respond({saved});
      }
      if (path==='/api/user/sites') {
        const body=req.postDataJSON();
        assert.equal(body.action,'layout');
        return respond({revision:head,html:detail.current,pages:['index.html'],path:'index.html',styles:{},assets:{}});
      }
      if (path==='/api/dev/changes') {
        const body=req.postDataJSON();
        changes.push(body);
        return respond(body.repo?{id:'ticket',branch:'dev-change-fixture',next:body.step==='apply'?'branch':'commit'}:body.step==='apply'?{next:'website',id:'private'}:{saved});
      }
      if (path==='/api/dev/audit') {
        const body=req.postDataJSON();
        audits.push(body);
        return respond(body.action==='audit'?{head,base,at:new Date().toISOString(),files:body.paths,total:2,
          checks:[{category:'SEO',status:'observed',path:'index.html',name:'Document title',message:'Add a title.'}]}:
          {origin:'https://demo.example.test',live:base,measurements:[{label:'k6 p95',current:82,baseline:75,unit:'ms',at:'2026-12-12',previousAt:'2026-12-10'}],unavailable:[]});
      }
      if (path==='/api/admin/tools/loadtest/run') {
        const body=req.postDataJSON();
        load.push(body);
        return respond(body.action==='review'?{success:true,approvalId:'single',plan:{...body,limits:{delay:10,p95:500,failureRate:0.05}}}:{success:true,testId:'fake'});
      }
      if (path==='/api/dev') {
        if (req.method()==='GET') return respond({sites:[{id:'one',name:'Local news',stage:'preview'}],github:true,audits:true,changes:true,websites:true,references:true,git:true,context:'owner',desktop:true,sandbox:'https://runner.test'});
        const body=req.postDataJSON();
        requests.push(body);
        if (stale) return route.fulfill({status:409,json:{error:'Revision changed'}});
        if (body.action==='catalog') return respond({repositories:[{id:55,name:'owner/repo',branch:'main'}],more:false});
        if (body.action==='file') return respond(detail);
        if (body.repo) return respond({...overview,name:'owner/repo',base:body.pr?base:null,
          title:body.pr?'Proposal':'Main branch',targetTip:body.pr?targetTip:undefined,pulls:[{number:14,title:'New page'}]});
        return respond(overview);
      }
      return route.fulfill({contentType:'text/html',body:'<body></body>'});
    });
    const button=name=>page.getByRole('button',{name,exact:typeof name==='string'});
    const click=name=>button(name).click();
    await page.goto('https://local.test/chat');
    await page.addScriptTag({content:script});
    assert.deepEqual(errors,[]);
    await page.getByRole('link',{name:'Dev'}).click();
    await page.waitForURL('**/dev');
    await page.addScriptTag({content:script});
    await click('Create website');
    await page.getByLabel('Website name').fill('Tide Studio');
    await page.getByLabel(/Brief · shown/).fill('A gallery on the waterfront.');
    await page.getByLabel(/Sections ·/).fill('Hours | Saturday mornings');
    await click('Screenshot');
    const sample=await page.screenshot({type:'png'});
    await page.getByLabel('Reference screenshot').setInputFiles({name:'example.png',mimeType:'image/png',buffer:sample});
    assert.equal(await button('Sample screenshot locally').isEnabled(),false);
    await page.getByLabel(/I have permission/).check();
    await click('Sample screenshot locally');
    await page.getByText(/Sample ready/).waitFor();
    await click('Preview website');
    for (const device of ['Mobile','Tablet','Desktop']) {
      await click(device);
      await page.getByText(/No horizontal overflow detected/).waitFor();
      const frame=page.frameLocator('iframe[title="Proposed website"]');
      await frame.getByRole('heading',{name:'Tide Studio'}).waitFor();
      assert.equal(await frame.locator('body').evaluate(el=>el.scrollWidth<=el.ownerDocument.documentElement.clientWidth),true);
    }
    assert.equal(websites.length,0);
    await click('Save private website');
    await page.getByRole('link',{name:'Review in Websites'}).waitFor();
    assert.equal(websites.length,1);
    assert.equal(await button('Draft a change request in Chat').count(),1);
    assert.ok(!JSON.stringify(websites).includes('data:image'));
    assert.equal(websites[0].action,'create');
    await click('Pair desktop');
    await page.getByLabel('One-time pairing code').waitFor();
    session.state='confirming';
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.getByLabel('Number displayed by your terminal').fill('123456');
    await click('Confirm pairing');
    await click('Request local check');
    await page.getByText(/Choose a relative file path/).waitFor();
    await click('Disconnect');
    await button('Pair desktop').waitFor();
    assert.deepEqual(actions.map(a=>a.action),['start','confirm','request','disconnect']);
    assert.ok(actions.every(a=>!a.path && !a.source));
    await click(/Local news/);
    await click('Audit');
    assert.equal(audits.length,0);
    await click('Run source audit');
    await page.getByText('Add a title.').waitFor();
    assert.deepEqual(audits[0],{site:'one',context:'owner',head,base,action:'audit',paths:['index.html']});
    await click('Read live site metrics');
    await page.getByText(/Change \+7 ms/).waitFor();
    const downloaded=page.waitForEvent('download');
    await click('Download report');
    assert.equal((await downloaded).suggestedFilename(),'dev-audit.json');
    assert.equal(load.length,0);
    await click('Files');
    await page.getByLabel('Changed files only').check();
    assert.equal(await button(/logo.jpg/).count(),0);
    await click(/index.html/);
    await click('Review cloud check');
    await click('Cancel');
    assert.equal(actions.length,4);
    await click('Review cloud check');
    await click('Approve cloud check');
    await page.getByText('No syntax errors detected.').waitFor();
    assert.deepEqual(actions.at(-1),{site:'one',context:'owner',head,base,action:'cloud',approved:true,path:'index.html'});
    await click('Edit a private draft');
    await page.getByLabel('Draft contents').fill('<main>Revised</main>');
    await page.getByLabel('Proposed diff').getByText(/Revised/).waitFor();
    page.once('dialog',dialog=>dialog.dismiss());
    await click('Checks');
    assert.equal(await page.getByLabel('Draft contents').inputValue(),'<main>Revised</main>');
    await click('Compare layouts');
    await page.frameLocator('iframe[title="Proposed page"]').getByText('Revised').waitFor();
    await page.frameLocator('iframe[title="Pinned page"]').getByText('Updated').waitFor();
    await click('Review · Apply to private draft');
    await click('Cancel decision');
    assert.equal(changes.length,0);
    await click('Review · Apply to private draft');
    await click('Approve · Apply to private draft');
    await button('Download revised file').waitFor();
    assert.equal(changes[0].draft,'<main>Revised</main>');
    assert.equal(await button(/Create GitHub branch/).count(),0);
    await click('Review · Save private revision');
    await click('Approve · Save private revision');
    await page.getByRole('link',{name:'Review in Websites'}).waitFor();
    assert.equal(changes.at(-1).version,8);
    assert.equal(changes.at(-1).id,'private');
    await click(/Current L1/);
    assert.match(await page.locator('#dev-focus').textContent(),/Updated/);
    assert.equal(await page.evaluate(()=>window.attacked),undefined);
    await click('Checks');
    await page.getByText('failed',{exact:true}).waitFor();
    await click('Change plan');
    await page.getByLabel('What should change?').fill('Improve the news page');
    await click('Prepare change plan');
    await button('Download plan').waitFor();
    const plan=await page.locator('pre').textContent();
    assert.ok(plan.includes('index.html:1 @ '+head));
    assert.ok(plan.includes('Investigate Preview'));
    assert.ok(!JSON.stringify(requests).includes('Improve the news page'));
    await click('All projects');
    await page.setViewportSize({width:390,height:844});
    await click('List my repositories');
    await click(/owner\/repo/);
    await click(/index.html/);
    await click('Edit a private draft');
    await page.getByLabel('Draft contents').fill('<p>Proposed</p>');
    await click('Review · Apply to private draft');
    await click('Approve · Apply to private draft');
    await click('Review · Create GitHub branch');
    await click('Approve · Create GitHub branch');
    await button('Review · Create detached commit').waitFor();
    assert.deepEqual(changes.map(c=>c.step),['apply','website','apply','branch']);
    assert.equal(changes.at(-1).id,'ticket');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByLabel('Review target').selectOption('14');
    await page.getByText('Proposal',{exact:true}).waitFor();
    stale=true;
    await click(/index.html/);
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByText('Updated').count(),0);
    assert.deepEqual(requests.at(-1),{repo:55,page:1,pr:14,context:'owner',head,base,targetTip,action:'file',path:'index.html'});
    assert.ok(requests.every(r=>['catalog','file','review'].includes(r.action)));
    stale=false;
    await page.goto('https://local.test/dev?site=one');
    await page.addScriptTag({content:script});
    await button(/index.html/).waitFor();
    assert.equal(requests.at(-1).site,'one');
    await page.setViewportSize({width:390,height:844});
    await click('Audit');
    await click('Run source audit');
    await page.getByText('Add a title.').waitFor();
    await page.goto('https://local.test/admin');
    await page.addScriptTag({content:script});
    await page.locator('input[type=url]').fill('https://qa.example.test');
    await click('Review load test');
    await click('Cancel review');
    assert.deepEqual(load.map(i=>i.action),['review']);
    await click('Review load test');
    await click('Authorize and run');
    await page.getByText(/Load test running on k6 Cloud/).waitFor();
    assert.equal(load.at(-1).approvalId,'single');
    assert.equal(load.at(-1).approved,true);
    assert.deepEqual(errors,[]);
    console.log('Dev audit, metrics, admin load approval, website builder, viewport comparison, private revision, draft diff, approvals, desktop pairing, cloud approval, website evidence, pinned PR, plan and stale review smoke passed');
  } finally {await browser.close();}
}
smoke().catch(e=>{console.error(e);process.exitCode=1;});
