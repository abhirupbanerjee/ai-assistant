import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright';
import {BrowserSessionManager} from './playwright';
import {plainText} from './supervision';
import type {Action} from './types';

const executablePath = process.env.TEST_CHROMIUM_PATH || chromium.executablePath();

test('only bounded UTF-8 plain text may cross the file boundary',()=>{
  assert.equal(plainText('notes.txt',Buffer.from('Notes')),'Notes');
  for (const name of ['../notes.txt','script.js','double.exe.txt']) assert.throws(()=>plainText(name,Buffer.from('a')));
  for (const bytes of [Buffer.from([0xff]),Buffer.alloc(131073),Buffer.from([0])]) assert.throws(()=>plainText('notes.txt',bytes));
});

test('supervised form, one-shot approval, private takeover, tabs and transfer decisions',
  {timeout:40000,skip:!existsSync(executablePath)}, async t=>{
  const browser = await chromium.launch({executablePath,headless:true});
  t.mock.method(chromium,'launch',async()=>browser);
  const manager = new BrowserSessionManager(60000);
  t.after(()=>manager.stop());
  const id = 'supervised';
  await manager.createSession(id,['example.test'],60000,true);
  const context = browser.contexts()[0];
  const page = context.pages()[0];
  context.setDefaultTimeout(4500);
  await context.route('https://example.test/**',route=>route.fulfill({
    contentType:'text/html',body:`
      <input id="city" aria-label="City">
      <select id="unit" aria-label="Unit"><option>USD</option><option>EUR</option></select>
      <a href="/report">Download</a>
      <button id="next" onclick="document.querySelector('form').hidden=false">Next</button>
      <form hidden onsubmit="event.preventDefault();document.title='done'"><button id="send">Continue</button></form>
      <button id="popup" onclick="window.open('/details')">Open details</button>
      <input type="file" id="file"><div style="height:2000px">List</div>`,
  }));
  await context.route('https://example.test/report',route=>route.fulfill({
    contentType:'text/plain',headers:{'Content-Disposition':'attachment; filename="notes.txt"'},body:'example download',
  }));
  const view = () => manager.getSnapshot(id).viewer;
  const waitForReview = (type:string) => new Promise<void>((resolve,reject)=>{
    const check = () => {
      if (view().review?.type === type) {
        clearTimeout(timer);
        manager.off('state',check);
        resolve();
      }
    };
    const timer = setTimeout(()=>{
      manager.off('state',check);
      reject(Error('Missing '+type+' review. '+view().notice));
    },4500);
    manager.on('state',check);
  });
  const run = (a:Action) => manager.deliver(id,a,false,{version:1,id:randomUUID(),sessionId:id,expires:Date.now()+60000,
    expectedRevision:a.expectedRevision},'settings-1');
  const observe = async () => (await run({type:'observe'})).observation!.revision!;
  const approve = (token = view().review!.id, policy='settings-1') => manager.control(id,{type:'approve',id:token},policy);
  const started = await run({type:'navigate',url:'https://example.test/'});
  const rev = started.observation!.revision;
  const fill = {type:'fill' as const,selector:'#city',value:'Nassau',expectedRevision:rev};
  assert.equal((await run(fill)).state,'needs_form_input');
  assert.equal(await page.inputValue('#city'),'');
  const token = view().review!.id;
  await approve(token);
  await assert.rejects(approve(token));
  assert.equal(await page.inputValue('#city'),'Nassau');
  assert.equal((await run(fill)).success,false);
  await run({...fill,expectedRevision:await observe()});
  await assert.rejects(approve(undefined,'settings-2'));
  await run({...fill,expectedRevision:await observe()});
  await page.evaluate(()=>document.querySelector('#city')!.replaceWith(document.createElement('input')));
  await assert.rejects(approve());
  await run({type:'select',selector:'#unit',value:'EUR',expectedRevision:await observe()});
  await approve();
  assert.equal(await page.inputValue('#unit'),'EUR');
  await run({type:'hover',selector:'#next',expectedRevision:await observe()});
  await approve();
  await run({type:'key',key:'Tab',expectedRevision:await observe()});
  await approve();
  await run({type:'click',selector:'#next',expectedRevision:await observe()});
  await approve();
  assert.equal(await page.isVisible('#send'),true);
  assert.equal((await run({type:'click',selector:'#send',expectedRevision:await observe()})).state,'final_confirm');
  assert.equal(view().review,undefined);
  assert.equal((await manager.observe(id,true)).screenshotDataUrl,undefined);
  assert.equal(await page.title(),'');
  const {takeoverEpoch} = await manager.takeover(id);
  const box = (await page.locator('#send').boundingBox())!;
  await manager.applyHumanInput(id,[{type:'click',x:box.x+4,y:box.y+4}],takeoverEpoch);
  assert.equal(await page.title(),'done');
  for (const type of ['dismissDialog','acceptDialog'] as const) {
    const ready = waitForReview('dialog');
    const confirmed = page.evaluate(()=>confirm('Review this change?'));
    await ready;
    const decision = {type,id:view().review!.id};
    await manager.answerDialog(id,decision,'settings-1');
    assert.equal(await confirmed,type==='acceptDialog');
    await assert.rejects(manager.answerDialog(id,decision,'settings-1'));
  }
  await Promise.all([waitForReview('upload'),page.locator('#file').click()]);
  const upload = view().review!;
  assert.equal(upload.type,'upload');
  await manager.control(id,{type:'reject',id:upload.id},'settings-1');
  await assert.rejects(manager.control(id,{type:'upload',id:upload.id,name:'x.txt',text:'abc'},'settings-1'));
  assert.equal(await page.locator('#file').evaluate((el:HTMLInputElement)=>el.files?.length),0);
  await Promise.all([waitForReview('upload'),page.locator('#file').click()]);
  await manager.control(id,{type:'upload',id:view().review!.id,name:'x.txt',text:'abc'},'settings-1');
  assert.equal(await page.locator('#file').evaluate((el:HTMLInputElement)=>el.files?.length),1);
  for (const choice of ['reject','download'] as const) {
    await Promise.all([waitForReview('download'),page.locator('a').click()]);
    const downloadId = view().review!.id;
    const result = await manager.control(id,{type:choice,id:downloadId},'settings-1');
    assert.equal(result.file,choice==='download'?'example download':undefined);
    await assert.rejects(manager.control(id,{type:'download',id:downloadId},'settings-1'));
  }
  await manager.resume(id);
  await manager.control(id,{type:'pause'},'settings-1');
  assert.equal((await run({type:'observe'})).success,false);
  await manager.control(id,{type:'unpause'},'settings-1');
  assert.ok((await run({type:'scroll',deltaY:200,expectedRevision:await observe()})).success);
  assert.ok((await run({type:'wait',text:'List',expectedRevision:await observe()})).success);
  const first = view().activeTab;
  await run({type:'click',selector:'#popup',expectedRevision:await observe()});
  const [popup] = await Promise.all([context.waitForEvent('page'),approve()]);
  await popup.waitForLoadState();
  assert.equal(view().tabs.length,2);
  assert.equal(view().activeTab,first);
  const second = view().tabs.find(tab=>tab.id!==first)!.id;
  await manager.control(id,{type:'switchTab',tabId:second},'settings-1');
  assert.equal(view().activeTab,second);
  assert.equal((await run({type:'observe'})).success,false);
  await popup.setContent('<input type=password>');
  assert.equal((await manager.resume(id)).state,'takeover');
  await manager.control(id,{type:'closeTab',tabId:second},'settings-1');
  assert.equal(view().activeTab,first);
  await assert.rejects(manager.control(id,{type:'newTab',url:'https://other.test/'},'settings-1'));
  await manager.control(id,{type:'navigate',url:'https://example.test/second'},'settings-1');
  await manager.resume(id);
  for (const type of ['back','forward','reload'] as const) {
    await run({type,expectedRevision:await observe()});
    await approve();
    assert.equal(page.url(),type==='back'?'https://example.test/':'https://example.test/second');
  }
  await manager.terminate(id);
  assert.equal(manager.hasSession(id),false);
});
