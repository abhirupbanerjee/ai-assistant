// Synthetic owner session only. No application server, network, sign-ins or real schedules.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {buildSync}=require('esbuild');
const fixture=`
  import {createRoot} from 'react-dom/client';
  import ChampPage from './src/app/(workspace)/champ/page';
  createRoot(document.body).render(<ChampPage/>);
`;
async function smoke() {
  const script=buildSync({stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()},
    bundle:true,jsx:'automatic',write:false,tsconfig:'tsconfig.json',
    define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:840}});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',dialog=>dialog.accept());
    const now=new Date().toISOString();
    const day={context:"1/7",enabled:true,online:true,rate:4,threads:[{id:'chat',title:'Local news'}],bindings:[],responsibilities:[],
      activity:[{id:'one',thread_id:'chat',state:'waiting_for_user',reason:'login',objective:'Check site',created_at:now,cents:4},
      {id:'two',thread_id:'chat',state:'completed',objective:'Delivered',coverage:'partial',change:'incomplete',created_at:now,cents:4}]};
    const tci='https://www.gov.tc/publicservice/government-tenders';
    const tender={reference:'TR 26/16',notice:'Updated tender closing date',url:tci+'/amendment'};
    const textComparison={version:1,reader:'static',characters:133750,matches:3,digest:'e'.repeat(64)};
    const actions=[];
    let output='mermaid';
    const png=await require('sharp')({create:{width:1200,height:720,channels:3,background:'#fff'}}).png().toBuffer();
    await page.route('**/*',async route=>{
      const request=route.request();
      const path=new URL(request.url());
      const body=request.postDataJSON() || {};
      if (body.action) actions.push(body.action);
      const respond=json=>route.fulfill({json});
      if (path.pathname==='/api/task-runs') {
        if (body.action==='retry') day.activity[0].state='queued';
        return respond({online:true,runs:[{...day.activity[0],generation:1,urls:['https://example.test/'],done:0,total:1,results:[]}]});
      }
      if (path.pathname!=='/api/champ') return route.fulfill({body:'<body></body>',contentType:'text/html'});
      if (path.searchParams.get('format')==='infographic') return route.fulfill({body:png,contentType:'image/png'});
      if (path.searchParams.has('report')) return respond({id:'two',brief:{objective:'Delivered',output},coverage:'partial',expires:now,
        audioState:'failed',sources:[{at:now,evidence:{url:'https://example.test/',status:'missing',reason:'login',depth:0}},
          {at:now,evidence:{url:'https://example.test/news',status:'ok',depth:0,comparison:'changed',excerpt:'First notice',textComparison}},
          {at:now,evidence:{url:tci,status:'ok',depth:0,excerpt:'1 changed',tenders:[{...tender,comparison:'changed'}]}}]});
      if (body.action==='testUrl') {
        if(body.url==='https://blocked.test/') return route.fulfill({status:409,json:{error:'Link 1 — blocked.test is blocked by browser policy.'}});
        if(body.url==='https://listed.test/') return respond({reader:'text',result:{status:'failed',reason:'threat'}});
        if(body.url==='https://example.test/news') return respond({reader:'text',result:{status:'ok',title:'News',
          heading:'Updates',excerpt:'First notice',textComparison:{...textComparison,matches:null}}});
        if(body.url===tci) return respond({reader:'tci',result:{status:'ok',title:'TCI Government Tenders',
          heading:'1 of 1 listed tenders matched',tenders:[tender]}});
        assert.equal(body.url,'https://bahamas.bonfirehub.com/portal/?tab=openOpportunities');
        return respond({reader:'bonfire',result:{status:'ok',title:'Bonfire',heading:'1 open opportunity',
          opportunities:[{id:'123',reference:'RFQ-123',name:'Repair works',closes:'2090-01-01T14:00:00Z'}]}});
      }
      if (body.action==='draft') return respond({content:'Check https://example.test/news weekdays at 7 am America/Nassau for a podcast'});
      const plan={urls:body.urls,champ:body,maxCents:12,rate:4,term:''};
      if (body.action==='preview') return respond({plan,next:now});
      if (body.action==='save') day.responsibilities=[{definition:plan,id:'fixture',thread_id:'chat',generation:1,
        state:'active',cadence:body.cadence,local_start:body.start,zone:body.zone}];
      if (body.action==='suspend') day.responsibilities[0].state='disabled';
      if (body.action==='delete') day.responsibilities=[];
      return respond(day);
    });
    await page.goto('https://app.test/champ?thread=chat');
    await page.addScriptTag({content:script});
    const click=name=>page.getByRole('button',{name,exact:typeof name==='string'}).click();
    await click('New responsibility');
    const format=page.getByLabel('Private output');
    await format.selectOption({label:'Mermaid diagram'});
    assert.equal(await format.inputValue(),'mermaid');
    await format.selectOption({label:'Infographic'});
    assert.equal(await format.inputValue(),'infographic');
    const urlField=page.getByLabel('Public HTTPS pages');
    const portal='https://bahamas.bonfirehub.com/portal/?tab=openOpportunities';
    await urlField.fill('blocked.test listed.test');
    await click('Test all listed pages');
    await page.getByRole('alert').filter({hasText:/blocked by browser policy/}).waitFor();
    await page.getByText(/appears on the threat list/).waitFor();
    await urlField.fill('[Bonfire]('+portal+'&utm_source=copy)\n'+portal);
    assert.equal(await page.getByRole('button',{name:'Test URL'}).count(),1);
    await click('Test URL');
    const row=page.getByRole('link',{name:'Repair works'});
    await row.waitFor();
    assert.equal(await row.getAttribute('href'),'https://bahamas.bonfirehub.com/opportunities/123');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await urlField.fill(tci);
    await page.getByText(/CHAMP compares TCI/).waitFor();
    await click('Test URL');
    const notice=page.getByRole('link',{name:tender.notice});
    await notice.waitFor();
    assert.equal(await notice.getAttribute('href'),tender.url);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await urlField.fill('example.test/news#updates');
    assert.equal(await row.count(),0);
    await click('Remove fragments and check base pages');
    await page.getByText('https://example.test/news',{exact:true}).waitFor();
    await click('Test URL');
    await page.getByText('Full visible text · 133,750 characters scanned').waitFor();
    await page.getByLabel(/Render JavaScript/).check();
    assert.ok(await page.getByLabel('Follow links').isDisabled());
    await page.getByLabel(/Render JavaScript/).uncheck();
    await urlField.fill('https://example.test/?token=secret');
    await page.getByText(/Only tab, category/).waitFor();
    assert.equal(await page.getByRole('button',{name:'Test URL'}).count(),0);
    await click('Use last chat request');
    await click('Preview brief');
    await page.getByText(/including retries/).waitFor();
    assert.equal(await page.getByLabel('Frequency').inputValue(),'weekdays');
    await page.getByLabel('Exact phrase').fill('update');
    assert.equal(await page.getByText('Save responsibility').count(),0);
    await click('Preview brief');
    await click('Save responsibility');
    await click('Suspend');
    await page.getByText('Edit and resume').waitFor();
    await page.getByText('More actions').click();
    await click('Delete');
    await click(/Review login/);
    await click('Retry this page once');
    await click(/Delivered/);
    await page.getByText(/Audio unavailable/).waitFor();
    await page.getByText(/3 phrase matches · 133,750 characters scanned/).waitFor();
    await page.getByText('TR 26/16 · Updated').waitFor();
    assert.equal(await notice.getAttribute('href'),tender.url);
    assert.match(await page.getByRole('link',{name:/Download Mermaid/}).getAttribute('href'),/format=mermaid$/);
    await page.locator('article svg .node').first().waitFor({timeout:15000});
    output='infographic';
    await click(/Delivered/);
    assert.match(await page.getByRole('link',{name:/Download infographic/}).getAttribute('href'),/format=infographic$/);
    await page.getByAltText(/Source changes/).evaluate(img=>img.decode());
    await click('Draft maintenance request');
    assert.match(await page.getByLabel(/Dev request/).inputValue(),/example\.test/);
    assert.deepEqual(actions,['testUrl','testUrl','testUrl','testUrl','testUrl','draft','preview','preview','save','suspend','delete','retry']);
    assert.deepEqual(errors,[]);
    console.log('Champ My Day editor, lifecycle, approvals and delivery smoke passed');
  } finally {await browser.close();}
}
smoke().catch(error=>{console.error(error);process.exitCode=1;});
