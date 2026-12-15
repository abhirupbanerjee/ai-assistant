import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chromium, type Route } from 'playwright';
import { binding, restore, matches, profilesReady, profileGuard } from './profile';
import { BrowserSessionManager } from './playwright';

const origin='https://account.example.test';
const sites=['account.example.test'];
const profile={id:randomUUID(),user:1,org:3,origin,until:Date.now()+60000};
const executablePath=process.env.TEST_CHROMIUM_PATH || chromium.executablePath();
process.env.BROWSER_PROFILE_SECRET=randomBytes(32).toString('hex');
process.env.BROWSER_PROFILE_KEY=randomBytes(32).toString('hex');

test('profile access requires separate keys, explicit worker allowlist and exact HTTPS origin',async()=>{
  assert.ok(profilesReady());
  const key=process.env.BROWSER_PROFILE_KEY;
  delete process.env.BROWSER_PROFILE_KEY;
  assert.throws(()=>binding(profile,sites));
  process.env.BROWSER_PROFILE_KEY=key;
  assert.deepEqual(binding(profile,sites),profile);
  assert.throws(()=>binding(profile,[]));
  for (const other of ['http://account.example.test',origin+':8080','https://other.example.test','https://example.test']) {
    assert.equal(matches(other,profile),false);
    assert.throws(()=>binding({...profile,origin:other},sites));
  }
  let blocked=false;
  const guard=profileGuard(profile);
  await guard({request:()=>({url:()=>origin}),fetch:async()=>({
    headers:()=>({location:'https://other.example.test/'}),dispose:async()=>{},
  }),abort:async()=>{blocked=true;}} as unknown as Route);
  assert.equal(blocked,true);
});

test('synthetic site saves eligible state only and reopens privately in an isolated context',
  {skip:!existsSync(executablePath)},async t=>{
    const browser=await chromium.launch({executablePath});
    t.mock.method(chromium,'launch',async()=>browser);
    const original=browser.newContext.bind(browser);
    t.mock.method(browser,'newContext',async (options:Parameters<typeof original>[0])=>{
      const context=await original(options);
      context.on('page',page=>{void page.route(origin+'/**',route=>route.fulfill({
        contentType:'text/html',body:'<h1>Private fixture</h1>',
      }));});
      return context;
    });
    const manager=new BrowserSessionManager(30000);
    t.after(()=>manager.stop());
    const first=randomUUID(),second=randomUUID();
    await manager.openProfile(first,sites,profile,null,30000);
    const ctx=browser.contexts()[0];
    const snap=manager.getSnapshot(first);
    assert.equal(snap.state,'takeover');
    assert.deepEqual((await manager.observe(first,true)).aria,[]);
    await assert.rejects(manager.remember(first,snap.takeoverEpoch));
    const item={name:'session',value:'synthetic-test-marker',domain:'account.example.test',path:'/',
      expires:Math.floor(Date.now()/1000)+300,secure:true,httpOnly:true};
    await ctx.addCookies([item,{...item,name:'sibling',domain:'.example.test'},
      {...item,name:'script',httpOnly:false},{...item,name:'temp',expires:-1},{...item,name:'plaintext',secure:false}]);
    await assert.rejects(manager.remember(first,0));
    const {encrypted}=await manager.remember(first,snap.takeoverEpoch);
    assert.doesNotMatch(encrypted,/synthetic-test-marker/);
    for (const patch of [{id:randomUUID()},{user:2},{org:null},{origin:'https://other.example.test'},
      {until:profile.until+1},{until:0}]) assert.throws(()=>restore(encrypted,{...profile,...patch}));
    const corrupted=Buffer.from(encrypted,'base64');
    corrupted[30]^=1;
    assert.throws(()=>restore(corrupted.toString('base64'),profile));
    await manager.terminate(first);
    await manager.openProfile(second,sites,profile,encrypted,30000);
    assert.equal(manager.getSnapshot(second).state,'takeover');
    assert.deepEqual((await browser.contexts()[0].cookies()).map(c=>c.name),['session']);
    await manager.resume(second);
    await assert.rejects(manager.remember(second,snap.takeoverEpoch));
    await manager.createSession('ordinary',sites);
    assert.deepEqual(await browser.contexts()[1].cookies(),[]);
    await assert.rejects(manager.remember('ordinary',0));
  });
