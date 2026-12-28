// Exercise the real worker on a loopback origin with synthetic navigation HTML.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');

async function test() {
  const worker = readFileSync('public/sw.js','utf8');
  const version = /CACHE_VERSION = '([^']+)'/.exec(worker)[1];
  assert.ok(readFileSync('src/components/pwa/RegisterSW.tsx','utf8').includes("SERVICE_WORKER_VERSION = '"+version+"'"));
  let release='First release';
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/sw.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end(worker);
    res.writeHead(200,{'Content-Type':'text/html'});
    res.end('<main>'+(path==='/offline'?'Offline':release)+'</main>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
    const page=await browser.newPage();
    await page.goto(origin+'/chat');
    await page.evaluate(async version=>{
      const old=await caches.open('app-shell-v15');
      await old.put('/chat',new Response('Old cached conversation'));
      await navigator.serviceWorker.register('/sw.js?v='+version);
      await navigator.serviceWorker.ready;
      if(!navigator.serviceWorker.controller)
        await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
    },version);
    assert.equal(await page.evaluate(()=>caches.has('app-shell-v15')),false);
    await page.reload();
    assert.equal(await page.locator('main').innerText(),'First release');
    release='Updated workspace';
    await page.reload();
    assert.equal(await page.locator('main').innerText(),release);
    await page.goto(origin+'/chat?files=1');
    assert.equal(await page.locator('main').innerText(),release);
    await page.context().setOffline(true);
    await page.reload();
    assert.equal(await page.locator('h1').innerText(),"You're offline");
    assert.equal(await page.evaluate(async()=>!!await caches.match(location.href)),false);
    await page.context().setOffline(false);
    await page.getByText(release,{exact:true}).waitFor({timeout:5000});
    assert.equal(page.url(),origin+'/chat?files=1');
    console.log('Old shell evicted, current Chat served after reload, public offline fallback verified');
  } finally {
    await browser?.close();
    server.close();
  }
}
test().catch(error=>{ console.error(error); process.exitCode=1; });
