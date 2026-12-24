// TEST_CHROME_PATH=/path/to/chrome node -r tsx/cjs scripts/test-desktop-approval.cjs
// Optional LIVE_MARKETPLACE=1 reads public listings. The only recipient is the
// loopback test server with isolated identities, in-memory storage and no LLM.
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const ts=require('typescript');
const {buildSync}=require('esbuild');
const {setup,start,nassau}=require('./desktop-test-browser.cjs');
const {fixture}=require('../src/lib/browser/desktop-fixture.ts');
const {isSameOrigin}=require('../src/lib/http-origin.ts');

const appScript=buildSync({
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import MessageInput from './src/components/chat/MessageInput';
    import {DEFAULT_CHAT_PREFERENCES} from './src/types/stream';
    import {ToastProvider} from './src/contexts/ToastContext';
    window.sent=[];
    function App(){
      const [preferences,change]=React.useState({...DEFAULT_CHAT_PREFERENCES,browserMode:'auto',webSearchEnabled:true});
      const [thread,setThread]=React.useState(null);
      return <ToastProvider><MessageInput visible draftScope="temporary-test" threadId={thread}
        onStartThread={async()=>{setThread('thread');return {id:'thread'}}}
        currentUploads={[]} preferences={preferences} onPreferencesChange={change}
        onSend={async(text,mode,prefs)=>{window.sent.push({text,grant:prefs.desktopGrant})}}/></ToastProvider>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  `},
  bundle:true,write:false,jsx:'automatic',tsconfig:'tsconfig.json',
  define:{'process.env':'{}','process.env.NODE_ENV':'"production"'}
}).outputFiles[0].text;

function endpoint(name,desktop){
  const source=readFileSync('src/app/api/browser-sessions/'+name+'/route.ts','utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  const handler={};
  const imports={
    '@/lib/browser/desktop':desktop,
    '@/lib/db/kysely':{getReadyDb:async()=>({})},
    '@/lib/task-runs/store':{hasRuns:async()=>false},
    '@/lib/auth':{getCurrentUser:async()=>({email:'operator@example.test'})},
    '@/lib/db/compat/tool-config':{getToolConfig:async()=>({isEnabled:true,config:{desktopEnabled:true}})},
    '../_helpers':{isSameOrigin,requireDbUserId:async()=>1,toErrorResponse:e=>({status:403,body:{error:e.message}})}
  };
  new Function('exports','require',compiled.outputText)(handler,id=>{assert.ok(id in imports,id);return imports[id]});
  return handler.POST;
}

test('Nassau request → authenticated decision → reviewed share → resume once → revoke',{timeout:180000},async t=>{
  const live=process.env.LIVE_MARKETPLACE==='1';
  const {ctx,page,open}=await setup(t,live,true);
  process.env.DATA_SOURCE_ENCRYPTION_KEY='ab'.repeat(32);
  const {desktop,controls,providers,events,kv}=await fixture();
  controls.role='super_admin';
  controls.desktopScroll=true;
  const companion=endpoint('companion',desktop), chat=endpoint('desktop',desktop);
  const server=require('node:http').createServer(async(req,res)=>{
    if (req.method==='GET' && req.url==='/chat') {
      res.writeHead(200,{'Content-Type':'text/html'});
      return res.end('<!doctype html><body><div id="root"></div></body>');
    }
    if (!['/api/browser-sessions/companion','/api/browser-sessions/desktop'].includes(req.url)) {
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end('{}');
    }
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const handler=req.url.endsWith('companion') ? companion : chat;
    const response=await handler(new Request(app+req.url,{headers:req.headers,method:'POST',body:Buffer.concat(chunks)}));
    res.writeHead(response.status,{'Content-Type':'application/json'});
    res.end(await response.text());
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const app='http://127.0.0.1:'+server.address().port;
  t.after(()=>server.close());
  if(!live) await ctx.route('https://www.facebook.com/**',route=>{
    const url=route.request().url();
    const html=body=>route.fulfill({contentType:'text/html',body});
    if(url===nassau) return html(`<div style="height:15000px" id="cars"></div><script>
      let id=0;
      function appendCars(){
        for (let i=0;i<10;i++) cars.insertAdjacentHTML('beforeend',
          '<a href="/marketplace/item/'+(++id)+'/">2016 Honda Fit '+id+'</a><br>');
      }
      appendCars();
      window.onscroll=appendCars;
    </script>`);
    const id=url.match(/item\/(\d+)\/$/)?.[1];
    if(id) return html('<main style="height:2200px"><h1>2016 Honda Fit '+id+'</h1>Listed in Nassau, NP<div>Details</div>BSD 8700 '+
      'Seller description '.repeat(45)+'</main>');
    return route.abort();
  });
  const ui=await ctx.newPage();
  ui.setDefaultTimeout(8500);
  ui.on('pageerror',e=>console.log('React error',e.message));
  await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:app});
  await ui.goto(app+'/chat');
  // The installed extension defaults to the deployment. Use the local app instead.
  await ctx.serviceWorkers()[0].evaluate(origin=>chrome.storage.local.set({assistantOrigin:origin}),app);
  await ui.addScriptTag({content:appScript});
  const message=ui.getByRole('textbox',{name:'Message',exact:true});
  const click=name=>ui.getByRole('button',{name,exact:true}).click();
  const prompt='Go to Facebook Marketplace and identify good quality 2014–2018 cars in Nassau Bahamas with no defects.';
  await message.fill(prompt);
  await click('Send message');
  await ui.getByText('https://www.facebook.com',{exact:true}).waitFor();
  await click('Deny');
  await ui.getByText('Website access requested').waitFor({state:'hidden'});
  assert.equal(await message.inputValue(),prompt);
  assert.equal(await ui.evaluate(()=>window.sent.length),0);
  assert.equal(kv.size,0);
  const review=await open(nassau);
  if(live){
    const closePrompt=async()=>{
      const close=page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).first();
      if(await close.isVisible()) await close.click({timeout:1500}).catch(()=>{});
    };
    await closePrompt();
    const timer=setInterval(()=>closePrompt().catch(()=>{}),350);
    t.after(()=>clearInterval(timer));
  }
  assert.equal(await review.locator('#limit').getAttribute('value'),'50');
  if (!live) {
    await review.fill('#limit','51');
    assert.equal(await review.locator('#limit').evaluate(el=>el.checkValidity()),false);
  }
  await review.fill('#limit',live?'6':'50');
  await review.click('#run');
  await review.waitForFunction(()=>document.getElementById('cancel').hidden,null,{timeout:110000});
  const text=await review.inputValue('#text');
  if (!live) {
    assert.match(text,/50 of 50 visited listings/);
    assert.equal(new Set(text.match(/https:\/\/www.facebook.com\/marketplace\/item\/\d+\//g)).size,50);
    assert.ok(text.length>12000 && text.length<=64000);
    assert.ok(text.includes(start+'item/50/'));
    console.log('50 unique listings, reviewed characters',text.length);
  }
  assert.ok(text.includes(start+'item/'));
  assert.ok(text.includes('Nassau'));
  if (!live) {
    await review.click('#share');
    await review.getByText(/No matching request found/).waitFor();
    assert.equal(await review.inputValue('#text'),text);
  }
  await ui.bringToFront();
  await click('Send message');
  await click('Allow once');
  for (const extra of [{},{origin:'https://other.test'},{origin:app,'x-agent-bot-api-key':'test'},{origin:app,'x-workspace-slug':'test'}]) {
    const response=await chat(new Request(app+'/api/browser-sessions/desktop',{
      method:'POST',headers:{host:new URL(app).host,...extra},body:JSON.stringify({action:'findPair'})
    }));
    assert.equal(response.status,403);
  }
  assert.equal(await ui.evaluate(()=>window.sent.length),0);
  const pairing=await ui.getByText(/Pairing .*15-minute link/).innerText();
  const ref=pairing.match(/Pairing ([a-f0-9]{8})/)[1];
  assert.equal(await review.inputValue('#code'),'');
  review.once('dialog',async dialog=>{
    assert.ok(dialog.message().includes(ref));
    assert.ok(dialog.message().includes('operator@example.test'));
    await dialog.dismiss();
  });
  await review.click('#share');
  await review.getByText(/Sharing cancelled/).waitFor();
  assert.ok(![...kv.keys()].some(k=>k.endsWith(':data')));
  review.once('dialog',dialog=>dialog.accept());
  await review.click('#share');
  await review.locator('aside').waitFor();
  await ui.waitForFunction(()=>window.sent.length===1);
  const [sent]=await ui.evaluate(()=>window.sent);
  assert.equal(sent.text,prompt);
  const id=sent.grant;
  const session={sessionId:'sess',threadId:'thread',organizationId:3,state:'observing',provider:'desktop',grantId:id};
  const read=()=>providers.command(1,session,{type:'observe'},true);
  const snapshot=(await read()).observation;
  assert.equal(snapshot.text,text);
  assert.equal(await review.inputValue('#code'),'');
  assert.equal(snapshot.url,'https://www.facebook.com');
  assert.ok(![...kv.values()].join('').includes('Marketplace listing comparison'));
  const scroll=await providers.command(1,session,{type:'scroll',expectedRevision:id,deltaY:300});
  assert.equal(scroll.checkpoint,null);
  await review.getByText(/Scrolled 300 pixels/).waitFor({timeout:10000});
  assert.equal((await read()).observation.text,text);
  await click('Disconnect');
  await ui.getByRole('button',{name:'Disconnect'}).waitFor({state:'hidden'});
  await assert.rejects(read());
  assert.equal(kv.size,0);
  assert.equal(await ui.evaluate(()=>window.sent.length),1);
  assert.ok(events.some(row=>row.includes('allowed_once')));
  if (live) return;

  // Changing the draft cancels automatic sending, even after approval.
  await review.close();
  await message.fill(prompt);
  if (!await ui.locator('details').filter({hasText:'Tools & sources'}).evaluate(el=>el.open)) await ui.getByText('Tools & sources',{exact:true}).press('Enter');
  await ui.getByLabel('Interactive browser').selectOption('desktop');
  await click('Send message');
  await click('Allow for 15 minutes');
  await message.fill('My edited draft');
  await click('Copy pairing link');
  const edited=await ui.evaluate(()=>navigator.clipboard.readText());
  const next=await open(nassau);
  next.on('dialog',dialog=>dialog.accept());
  await next.click('#manual summary');
  await next.fill('#code',edited);
  await next.click('#share');
  await next.locator('aside').waitFor();
  await ui.getByText(/Tab sharing active/).first().waitFor();
  assert.equal(await ui.evaluate(()=>window.sent.length),1);
  assert.equal(await message.inputValue(),'My edited draft');
  await ui.bringToFront();
  await ui.getByRole('button',{name:'Disconnect',exact:true}).press('Enter');
  await ui.getByRole('button',{name:'Disconnect'}).waitFor({state:'hidden'});
  await next.close();

  // Without a known target, the extension requests just the origin. It
  // waits for the owner before sending any reviewed text or images.
  await ui.bringToFront();
  if (!await ui.locator('details').filter({hasText:'Tools & sources'}).evaluate(el=>el.open)) await ui.getByText('Tools & sources',{exact:true}).press('Enter');
  await ui.getByLabel('Interactive browser').selectOption('desktop');
  await ui.getByRole('button',{name:'Share tab'}).press('Enter');
  // Repeat automatic pairing on a new request, before the origin is known.
  const unknown=await open(nassau);
  assert.equal(await unknown.inputValue('#code'),'');
  unknown.on('dialog',dialog=>dialog.accept());
  await unknown.click('#share');
  await unknown.getByText(/Approve temporary website access/).waitFor();
  await ui.getByText('Website access requested').waitFor();
  assert.equal([...kv.keys()].some(k=>k.endsWith(':data')),false);
  await click('Allow for 15 minutes');
  await unknown.locator('aside').waitFor();
  await ui.getByText(/Tab sharing active/).first().waitFor();
  await ui.bringToFront();
  await ui.getByRole('button',{name:'Disconnect',exact:true}).press('Enter');
  await ui.getByRole('button',{name:'Disconnect'}).waitFor({state:'hidden'});
  assert.equal(kv.size,0);
});
