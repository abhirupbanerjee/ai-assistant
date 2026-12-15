// Invoked only by the isolated --browser copy. No downloads, TLS exceptions, DNS
// overrides or sandbox switches. The production next-start test is independent.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const root = dirname(process.cwd());
assert.match(root, /^\/tmp\/site-routing\.[a-zA-Z0-9]+$/);
assert.equal(process.env.DATA_DIR, join(root,'data'));
assert.deepEqual(fs.readdirSync(process.env.DATA_DIR), []);
const { NextRequest } = require('next/server');
const middleware = require('./src/middleware').default;
const route = require('./src/app/api/site-runtime/[subdomain]/route');
const { initializeSiteDatabase, provisionSiteUser } = require('./src/lib/db/compat');
const { saveSiteBuild } = require('./src/lib/site-hosting/store');
const { makePreviewToken } = require('./src/lib/site-hosting/tokens');
const source = require('./pocket-notes.build.json');
const api = '/__site/data/notes';

async function flow(browser, viewport, app) {
  const ctx = await browser.newContext({viewport, isMobile:viewport.width === 390, hasTouch:viewport.width === 390});
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', () => errors.push('page error'));
  await ctx.route('**/*', r => [app.origin, app.live].includes(new URL(r.request().url()).origin) ? r.continue() : (errors.push('external request'), r.abort()));
  const el = id => page.locator('#'+id);
  const click = id => el(id).click();
  const shown = id => el(id).waitFor({state:'visible'});
  const hidden = id => el(id).waitFor({state:'hidden'});
  const cards = page.locator('article.card');
  const count = async n => {
    await page.waitForFunction(n => document.querySelectorAll('article.card').length === n && document.querySelector('#countLine')?.textContent === n+(n===1?' note':' notes'), n);
  };
  const layout = async () => {
    assert.equal(await page.getByRole('navigation').count(),1); assert.equal(await page.getByRole('main').count(),1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  const login = async user => {
    await page.getByLabel('Username').fill(user); await page.getByLabel('Password').fill(app.password);
    await page.getByRole('button',{name:'Sign in'}).press('Enter'); await shown('newNoteBtn');
  };
  const cardTitle = async text => { await page.getByRole('heading',{name:text,exact:true}).waitFor(); };
  try {
    await page.goto(app.link() + '&__edit=1'); await login('visitor-a');
    const editorLink = page.getByRole('link',{name:'Edit in chat',exact:true});
    const editUrl = new URL(await editorLink.getAttribute('href'));
    assert.equal(editUrl.pathname,'/sites'); assert.equal(editUrl.searchParams.get('page'),'index.html');
    assert.equal(editUrl.searchParams.has('__preview'),false);
    await shown('empty'); await layout(); await hidden('banner');
    await el('newNoteBtn').press('Enter'); await shown('noteTitle'); await page.keyboard.press('Escape'); await hidden('noteModal');
    await click('newNoteBtn'); await el('noteTitle').fill('First'); await el('noteDesc').fill('Synthetic body');
    // Desktop exercises the current response; mobile simulates an older server.
    app.legacy = viewport.width === 390; const before = app.writes;
    await click('noteSave'); await cardTitle('First'); await hidden('noteModal'); await hidden('banner'); await count(1);
    assert.equal(app.writes,before+1); const id = await cards.getAttribute('data-id');
    await page.reload(); await cardTitle('First'); await count(1);
    await page.getByRole('button',{name:'Edit note'}).click(); await el('noteTitle').fill('Edited');
    const beforeEdit = app.writes;
    // Force two submit events in the same turn, even though Save is disabled
    // by the first. The JS in-flight guard must also reject the second event.
    await el('noteSave').evaluate(b => { b.click(); b.dispatchEvent(new Event('click')); });
    await cardTitle('Edited'); assert.equal(await cards.getAttribute('data-id'),id); assert.equal(app.writes,beforeEdit+1);
    await el('searchInput').fill('dit'); await count(1); await el('searchInput').fill('absent'); await count(0); await shown('emptySearch');
    await el('searchInput').fill(''); await count(1);
    await page.getByRole('link',{name:'About',exact:true}).press('Enter'); await cardTitle('About Pocket Notes'); await layout();
    assert.equal(new URL(await editorLink.getAttribute('href')).searchParams.get('page'),'about.html');
    await page.getByRole('link',{name:'My Notes',exact:true}).click(); await cardTitle('Edited');
    app.failList = true; await page.reload(); await shown('banner'); await click('bannerRetry'); await cardTitle('Edited'); await hidden('banner');
    await click('logoutBtn'); await login('visitor-b'); await shown('empty'); await count(0);
    const statuses = await page.evaluate(async ({api,id}) => {
      const post = {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,data:{title:'Denied'}})};
      return [(await fetch(api,post)).status,(await fetch(api+'/'+id,{method:'DELETE'})).status];
    },{api,id}); assert.deepEqual(statuses,[404,404]);
    await click('logoutBtn'); await login('visitor-a'); await cardTitle('Edited'); await count(1);
    await page.getByRole('button',{name:'Delete note'}).click(); await click('confirmCancel'); await count(1);
    await page.getByRole('button',{name:'Delete note'}).click(); await el('confirmOk').press('Enter'); await shown('empty');
    await page.reload(); await shown('empty'); await count(0); assert.deepEqual(errors,[]);
    console.log(`PASS Pocket Notes ${viewport.width}x${viewport.height}: login, landmarks, CRUD, search, isolation, retry, navigation and reload`);
  } finally { await ctx.close(); }
}

async function main() {
  const app = {writes:0, password:randomUUID()};
  const server = http.createServer(async (req,res) => {
    try {
      const origin = 'http://'+req.headers.host;
      if (![app.origin,app.live].includes(origin)) {res.writeHead(404).end(); return;}
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const init = {method:req.method,headers:req.headers,...(chunks.length && {body:Buffer.concat(chunks)})};
      const url = new URL(req.url,origin); const rewrite = await middleware(new NextRequest(url,init));
      assert.ok(rewrite.headers.has('x-middleware-rewrite'));
      const headers = new Headers(req.headers);
      for (const k of rewrite.headers.get('x-middleware-override-headers').split(',')) headers.set(k,rewrite.headers.get('x-middleware-request-'+k));
      let result = await route[req.method](new NextRequest(url,{...init,headers}),{params:Promise.resolve({subdomain:'notes'})});
      if (url.pathname===api && req.method==='POST') {
        app.writes++; if(app.legacy && result.ok) { app.legacy=false; result=Response.json({id:(await result.json()).id}); }
      } else if(url.pathname===api && req.method==='GET' && app.failList) {app.failList=false; result=Response.json({error:'simulated'},{status:503});}
      res.writeHead(result.status,Object.fromEntries(result.headers)); res.end(Buffer.from(await result.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base = `localhost:${server.address().port}`;
  Object.assign(process.env,{SITE_BASE_URL:`http://${base}`, NEXTAUTH_URL:`http://${base}`, SITE_SIGNING_SECRET:randomUUID(), SITE_HOSTING_ENABLED:'true'});
  Object.assign(app,{origin:`http://preview--notes.${base}`,live:`http://notes.${base}`});
  let chrome, browser;
  try {
    const id=randomUUID(), release=await saveSiteBuild(id,{files:{'index.html':'Previous live release'},collections:[{name:'quotes',access:'public-read',seed:[{text:'Read only'}]}]});
    initializeSiteDatabase(id,release.manifest);
    async function draft() {
      const build=await saveSiteBuild(id,source); initializeSiteDatabase(id,build.manifest,build.revision);
      for(const name of ['visitor-a','visitor-b']) await provisionSiteUser(id,name,app.password,build.revision);
      fs.writeFileSync(join(process.env.DATA_DIR,'registry.json'),JSON.stringify([{id,subdomain:'notes',paused:false,live_revision:release.revision,draft_revision:build.revision}]));
      app.link=()=>app.origin+'/?__preview='+makePreviewToken(id,build.revision);
    }
    const profile=join(root,'browser-profile');
    chrome=spawn(process.env.CHROME_BIN,['--headless','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
    let failed=false; chrome.on('error',()=>{failed=true;});
    const endpoint=join(profile,'DevToolsActivePort');
    for(let i=0;!fs.existsSync(endpoint);i++) {
      if(failed || chrome.exitCode!==null || chrome.signalCode || i===100) throw Error('Sandboxed browser unavailable before navigation');
      await delay(100);
    }
    browser=await require('playwright').chromium.connectOverCDP(`http://127.0.0.1:${Number(fs.readFileSync(endpoint,'utf8').split('\n')[0])}`);
    for(const viewport of [{width:1280,height:900},{width:390,height:844}]) {await draft(); await flow(browser,viewport,app);}
    const page=await browser.newPage(); await page.goto(app.live); assert.equal(await page.locator('body').innerText(),'Previous live release');
    const statuses = await page.evaluate(async () => {
      const path='/__site/data/quotes', {records} = await (await fetch(path)).json();
      return [(await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{text:'Denied'}})})).status,
        (await fetch(path+'/'+records[0].id,{method:'DELETE'})).status];
    }); assert.deepEqual(statuses,[403,403]);
  } finally { if(browser) await browser.close(); chrome?.kill(); server.closeAllConnections(); server.close(); }
}
// Do not print Playwright call logs (navigation URLs include a preview capability).
main().catch(e=>{console.error(e.message.startsWith('Sandboxed browser')?e.message:'Browser regression failed at '+(e.stack?.match(/site-pocket-browser\.cjs:\d+/g)?.slice(0,3).join(' from ') || 'setup'));process.exitCode=1;});
