// Local integration smoke for the real React components with synthetic owner/admin responses.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {buildSync} = require('esbuild');

const fixture = `
  import {useState} from 'react';
  import TaskCenter from './src/components/chat/TaskCenter';
  import BrowserControls, {useDesktopShare} from './src/components/chat/BrowserControls';
  function Chat() {
    const [preferences,change] = useState({browserMode:'auto'});
    return <><TaskCenter/><BrowserControls sharing={useDesktopShare('owned')} threadId="owned" disabled={false} preferences={preferences} change={change}/></>;
  }
  import {createRoot} from 'react-dom/client';
  import RegionReview from './src/app/sites/RegionReview';
  import BrowserDashboard from './src/components/admin/BrowserDashboard';
  import {settings} from './src/lib/browser/settings';
  const data = {start:true,next:true,config:settings({}),categories:[{id:10,name:'Restricted'}],
    health:{status:'Online',responsive:true},revision:'policy',shares:[],events:[],usage:[],
    profiles:[{id:'sign-in',user_id:1,organization_id:2,origin:'https://example.test',expires_at:new Date().toISOString()}],
    tasks:{summary:{online:true,age:10,failures:0,queued:1,attempts:2,cents:4},audit:[],
      items:[{id:'runtest',user_id:1,organization_id:2,generation:4,state:'queued',scheduled:false}]},
    sessions:[{id:'session',provider:'cloud',user_id:1,organization_id:2,created_at:new Date().toISOString(),state:'observing'}]};
  window.ops = [];
  window.confirm = () => true;
  const runs=[];
  const center={muted:false,schedules:[],runs,alerts:[]};
  window.fetch = async (path,init={}) => {
    const body = JSON.parse(init.body || '{}');
    if (body.action) window.ops.push(body);
    if (body.action === 'settings') return Response.json({enabled:true,cloud:true,auto:true,background:true,history:true});
    if (path.startsWith('/api/task-runs')) {
      if (path.endsWith('view=badge')) return Response.json({available:!!runs.length || !!center.schedules.length,
        unread:center.alerts.filter(a=>!a.read_at).length});
      if (path.endsWith('view=overview')) return Response.json(center);
      if (body.action==='schedule') {
        center.schedules.push({id:'weeklytest',generation:2,title:'Catalog',thread_id:'owned',
          zone:body.zone,local_start:body.start,cadence:body.cadence,catch_up:body.catchUp,max_cents:24,
          next_at:'2090-01-01T14:00:00Z',state:'active'});
        center.alerts.push({id:'1',kind:'changed',thread_id:'owned',title:'Catalog',run_id:'pilot',created_at:new Date().toISOString()});
      } else if (body.action==='disableSchedule') center.schedules[0].state='disabled';
      else if (body.action==='mute') center.muted=body.muted;
      else if (body.action==='read') center.alerts[0].read_at=new Date().toISOString();
      else if (body.action==='compare') runs.push({id:'pilot',generation:0,state:'queued',urls:body.urls,
        term:body.term,done:0,total:2,launches:0,cents:0,results:[],created:new Date().toISOString()});
      else if (body.action) {
        if (body.generation!==runs[0].generation) return Response.json({error:'stale'},{status:409});
        const state={pause:'paused',resume:'waiting_for_user',retry:'running',cancel:'cancelled'}[body.action];
        Object.assign(runs[0],{state,generation:body.generation+1,reason:body.action==='resume'?'login':null});
      }
      return Response.json({runs,online:true,rate:4,schedulesEnabled:true});
    }
    if (body.action === 'reviewPages') return Response.json({pages:['index.html','about.html']});
    if (body.action === 'clearProfile') data.profiles=[];
    if (body.action === 'cancelRun') data.tasks.items=[];
    if (body.action === 'terminate') data.sessions = [];
    if (body.action === 'save') data.config = body.config;
    return Response.json(data);
  };
  const root=createRoot(document.body);
  window.showChat = () => root.render(<Chat/>);
  root.render(<>
    <RegionReview id="fixture" version={3} revision="draft" busy={false}
      act={async (action,params) => window.ops.push({action,...params})} />
    <BrowserDashboard/>
  </>);
`;

async function smoke() {
  const script = buildSync({stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()},
    bundle:true,jsx:'automatic',write:false,tsconfig:'tsconfig.json',
    define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
  const browser = await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('https://app.test/**',route=>route.fulfill({contentType:'text/html',body:'<body></body>'}));
    await page.goto('https://app.test/');
    await page.addScriptTag({content:script});
    const click = name => page.getByRole('button',{name,exact:true}).click();
    await page.getByText('Annotate a screenshot or compare cloud viewports').click();
    await page.getByLabel('Preview page').selectOption('about.html');
    await page.getByLabel('Local screenshot').setInputFiles({name:'local.png',mimeType:'image/png',
      buffer:await page.screenshot({clip:{x:0,y:0,width:400,height:300}})});
    const image = page.getByAltText('Selected page for annotation');
    await image.evaluate(element => { element.parentElement.style.width = '200px'; });
    await image.scrollIntoViewIfNeeded();
    const box = await image.boundingBox();
    await page.mouse.move(box.x+20,box.y+30);
    await page.mouse.down();
    await page.mouse.move(box.x+140,box.y+90,{steps:3});
    await page.mouse.up();
    await page.getByLabel('Requested change').fill('Move title');
    await click('Create draft with feedback');
    const [pages,annotation] = await page.evaluate(()=>window.ops);
    assert.deepEqual(pages,{action:'reviewPages',id:'fixture',version:3,revision:'draft',page:'index.html'});
    assert.deepEqual(annotation,{action:'annotate',revision:'draft',page:'about.html',content:'Move title',
      region:{x:40,y:60,w:240,h:120,width:400,height:300}});
    await click('End session');
    await page.getByText('Access ended.').waitFor();
    await page.getByText('Platform policy and limits').click();
    await page.getByLabel('Desktop sharing').check();
    await page.getByLabel('Remember cloud sign-in with owner consent').check();
    await page.getByLabel('Remembered sign-in hosts',{exact:false}).fill('example.test');
    await page.getByText(/New sites require no configuration changes/).waitFor();
    assert.equal(await page.getByLabel('Block threats with HaGeZi TIF Mini').isChecked(),true);
    await page.getByLabel(/Blocked public domains/).fill('blocked.test');
    await click('Select Dev settings');
    await click('Select Champ settings');
    assert.equal(await page.evaluate(()=>window.ops.length),3);
    assert.equal(await page.getByText(/Check both browser tools/).count(),0);
    assert.equal(await page.getByLabel('Read-only cloud sessions').isChecked(),true);
    await page.getByText('Block additional categories',{exact:false}).click();
    await page.getByLabel('Restricted').check();
    await click('Save browser policy');
    await page.getByText('Policy saved.').waitFor();
    const ops = await page.evaluate(()=>window.ops);
    assert.deepEqual(ops[2],{action:'terminate',id:'session'});
    assert.equal(ops[3].config.desktopEnabled,true);
    assert.equal(ops[3].config.champBlockedHosts,'blocked.test');
    assert.equal(ops[3].config.champThreatFeed,true);
    assert.equal(ops[3].config.allowlist,'');
    assert.deepEqual(ops[3].config.blockedCategories,[10]);
    for (const key of ['devEnabled','devChangesEnabled','devWebsitesEnabled','devAuditsEnabled','backgroundEnabled','champEnabled','schedulesEnabled']) {
      assert.equal(ops[3].config[key],true,key);
    }
    for (const key of ['devGitEnabled','handoffsEnabled','devDesktopEnabled','devSandboxEnabled']) {
      assert.equal(ops[3].config[key],false,key);
    }
    assert.equal(ops[3].config.schedulesEnabled,true);
    assert.equal(ops[3].config.profileHosts,'example.test');
    assert.equal(ops[3].config.profilesEnabled,true);
    await page.getByText('Active runs and schedules',{exact:false}).click();
    await click('Cancel run');
    await page.getByText('Run cancelled.').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.ops[4]),{action:'cancelRun',id:'runtest',generation:4});
    await click('Clear site');
    await page.getByText('Cloud sign-in cleared.').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.ops[5]),{action:'clearProfile',id:'sign-in'});
    await page.evaluate(()=>window.showChat());
    await click('Background tasks');
    await page.getByLabel('Public HTTPS pages',{exact:false}).fill('https://example.test/a\nhttps://example.test/b');
    await page.getByLabel('Phrase to compare',{exact:false}).fill('Price');
    await page.getByText('Estimated maximum 24¢',{exact:false}).waitFor();
    await click('Start comparison');
    await click('Pause');
    await click('Resume');
    await page.getByText('Sign-in detected.',{exact:false}).waitFor();
    await click('Retry this page once');
    await page.getByRole('combobox',{name:'Interactive browser'}).selectOption('off');
    await page.getByText('New comparisons and retries',{exact:false}).waitFor();
    assert.equal(await page.getByText('Start comparison').count(),0);
    await click('Cancel run');
    await page.getByText('cancelled',{exact:true}).waitFor();
    const actions=await page.evaluate(()=>window.ops.slice(7));
    assert.deepEqual(actions.map(a=>a.action),['compare','pause','resume','retry','cancel']);
    assert.equal(actions[0].threadId,'owned');
    assert.equal(actions[0].term,'Price');
    assert.equal(actions[0].rate,4);
    await page.getByRole('combobox',{name:'Interactive browser'}).selectOption('auto');
    await page.getByLabel('Public HTTPS pages',{exact:false}).fill('https://example.test/a\nhttps://example.test/b');
    await page.getByRole('combobox',{name:'Run',exact:true}).selectOption('weekly');
    await page.getByLabel('Time zone').fill('America/Nassau');
    await page.getByLabel('First local start').fill('2090-01-01T09:00');
    await page.getByLabel('Catch up once',{exact:false}).check();
    await page.getByText('First run · 2090-01-01 14:00 UTC').waitFor();
    await click('Save schedule');
    await page.getByText('Schedule saved.',{exact:false}).waitFor();
    const schedule=await page.evaluate(()=>window.ops.at(-1));
    assert.equal(schedule.catchUp,true);
    assert.equal(schedule.cadence,'weekly');
    await click(/Tasks & approvals.*1.*unread/);
    await page.getByText('Source excerpts changed',{exact:false}).waitFor();
    await page.getByLabel('Mute routine completions').click();
    await page.getByRole('checkbox',{name:'Mute routine completions',checked:true}).waitFor();
    await click('Mark read');
    await click('Schedules');
    await click('Disable schedule');
    await page.getByText('Catalog · disabled').waitFor();
    await click('Runs');
    await click('Results and controls');
    await page.getByRole('dialog').getByText('cancelled',{exact:true}).waitFor();
    await click('Close tasks');
    assert.deepEqual((await page.evaluate(()=>window.ops.slice(-3))).map(a=>a.action),['mute','read','disableSchedule']);
    assert.deepEqual(errors,[]);
    console.log('Region review, browser dashboard and background controls smoke passed');
  } finally { await browser.close(); }
}
smoke().catch(error => { console.error(error); process.exitCode=1; });
