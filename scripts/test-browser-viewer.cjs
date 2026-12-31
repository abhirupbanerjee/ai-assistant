// Exercise the actual React components with a synthetic session and local event stream.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {buildSync} = require('esbuild');

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import Viewer from './src/components/chat/viewers/BrowserSessionViewer';
  import Controls, {useDesktopShare} from './src/components/chat/BrowserControls';

  const session = {sessionId:'session',provider:'cloud',routeReason:'test',threadId:'thread',task:'Find price'};
  const viewer = {activeTab:'first',paused:false,tabs:[
    {id:'first',origin:'https://example.test'},{id:'second',origin:'https://other.test'},
  ]};
  window.ops = [];
  window.confirm=()=>true;
  const profile={origin:'https://example.test',until:Date.now()+3600000,saved:false};
  let privateSession=false;
  window.fetch = async (path,init={}) => {
    const body = JSON.parse(init.body || '{}');
    let data = privateSession ? {session,profile} : {session};
    if (path.endsWith('/profiles')) {
      if (body.action==='list') return Response.json({hours:1,sites:[profile.origin],
        profiles:privateSession ? [{...profile,id:'profile-id'}] : []});
      window.ops.push(body);
      if (body.action==='remember') profile.saved=true;
      if (body.action==='clear') privateSession=false;
      else privateSession=true;
      return Response.json({sessionId:'session'});
    }
    if (path.endsWith('desktop')) data = {profiles:true,enabled:true,cloud:true,desktop:true,auto:true};
    if (path.includes('?threadId=')) {
      data = {sessions:[{id:'session',origin:'example.test',provider:'cloud',createdAt:new Date().toISOString()}]};
    }
    if (path.endsWith('control')) {
      if (body.type==='navigate') window.address=body.url;
      window.ops.push(body.type);
      if (body.type === 'pause') viewer.paused = true;
      if (body.type === 'unpause') viewer.paused = false;
      viewer.review = undefined;
      window.push();
      data = {state:'observing',threadId:'thread'};
    }
    if (init.method === 'DELETE') window.ops.push('end');
    return Response.json(data);
  };
  window.EventSource = class {
    constructor() {
      window.push = review => {
        if (review) viewer.review = review;
        this.onmessage({data:JSON.stringify({type:'state',state:privateSession?'takeover':'observing',takeoverEpoch:5,url:'https://example.test',viewer})});
      };
      setTimeout(() => {this.onopen(); window.push();},10);
    }
    close() {}
  };
  function App() {
    const [open,setOpen] = React.useState(true);
    const sharing=useDesktopShare('thread');
    return open
      ? <Viewer sessionId="session" onClose={()=>setOpen(false)} onResume={()=>{window.ops.push('continue');return true}}/>
      : <Controls sharing={sharing} threadId="thread" preferences={{}} change={()=>{}} disabled={false} onOpen={()=>setOpen(true)}/>;
  }
  createRoot(document.body).render(<App/>);
`;

async function smoke() {
  const script = buildSync({
    stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()},
    bundle:true,jsx:'automatic',write:false,tsconfig:'tsconfig.json',
    define:{'process.env.NODE_ENV':'"production"'},
  }).outputFiles[0].text;
  const browser = await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.setContent('<body></body>');
    await page.addScriptTag({content:script});
    const click = name => page.getByRole('button',{name,exact:true}).click();
    await page.getByLabel('Cloud browser address').fill('new.example.test');
    await click('Go');
    assert.equal(await page.evaluate(()=>window.address),'https://new.example.test');
    await click('Pause automation');
    await click('Resume automation');
    await page.evaluate(()=>window.push({type:'step',id:'demo',label:'fill City',origin:'https://example.test'}));
    await click('Allow once');
    await click('Hide panel');
    await click('Sessions');
    await page.getByText(/Reopen/).click();
    await click('End session');
    await page.getByText('Sessions').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.ops),['navigate','pause','unpause','approve','continue','end']);
    await click('Cloud sign-ins');
    await click('Sign in privately');
    await click('Remember sign-in');
    await page.getByText(/Saved until/).waitFor();
    await click('Hide panel');
    await click('Cloud sign-ins');
    await click('Open privately');
    await page.getByText(/Saved until/).waitFor();
    await click('Hide panel');
    await click('Cloud sign-ins');
    await click('Clear site');
    await page.getByRole('button',{name:'Sign in privately',exact:true}).waitFor();
    const profileOps=await page.evaluate(()=>window.ops.slice(6));
    assert.deepEqual(profileOps.map(op=>op.action),['start','remember','open','clear']);
    assert.equal(profileOps[1].consent,true);
    assert.equal(profileOps[1].epoch,5);
    assert.equal(profileOps[2].id,'profile-id');
    assert.deepEqual(errors,[]);
    console.log('Viewer React interaction smoke passed');
  } finally {
    await browser.close();
  }
}

smoke().catch(error => { console.error(error); process.exitCode=1; });
