// Run from the repository root with TEST_CHROME_PATH pointing at Chrome for Testing.
const {chromium} = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

test('companion shares only reviewed titles and tables and can revoke the snapshot', {timeout:30000}, async t => {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(),'assistant-ext-'));
  t.after(() => fs.rmSync(ext,{recursive:true,force:true}));
  fs.cpSync('extensions/browser-companion',ext,{recursive:true});
  const manifestPath = path.join(ext,'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  // Simulate the toolbar's activeTab permission on the local fixture only.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  fs.writeFileSync(manifestPath,JSON.stringify(manifest));
  const approvals = [];
  let stopped = 0;
  const decisions = [];
  const server = http.createServer(async (req,res) => {
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      res.writeHead(200,{'Content-Type':'application/json'});
      if (body.action === 'inspect') {
        return res.end(JSON.stringify({origin:body.origin,recipient:'pilot@example.test',images:true}));
      }
      if (body.action === 'approve') approvals.push({body,origin:req.headers.origin});
      if (body.action === 'stop') stopped++;
      if (body.action === 'pulse' || body.action === 'decide') {
        if (body.action === 'decide') decisions.push(body.allow);
        return res.end(JSON.stringify({step:{token:'step',deltaY:180,expires:Date.now()+30000}}));
      }
      return res.end(JSON.stringify({id:'demo',secret:'synthetic'}));
    }
    res.writeHead(200,{'Content-Type':'text/html'});
    res.end('<title>Public list &amp; contacts</title><body style="min-height:2400px"><p>Public list</p><p hidden>hidden value</p><textarea>private input</textarea>' +
      '<table><tr><td><b>Apples</b></td><td>42</td></tr></table>' +
      '<table><tr><td>Other</td></tr></table>'.repeat(4));
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:'+server.address().port;
  const ctx = await chromium.launchPersistentContext('', {
    executablePath:process.env.TEST_CHROME_PATH,headless:true,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-background-networking'],
  });
  try {
    ctx.setDefaultTimeout(6000);
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await ctx.pages()[0].goto(url);
    for (const include of [false,true]) {
      const [review] = await Promise.all([ctx.waitForEvent('page'),worker.evaluate(async url => {
        const tab = (await chrome.tabs.query({})).find(t => t.url === url+'/');
        await chrome.storage.session.set({demo:{id:tab.id,windowId:tab.windowId,url:tab.url}});
        await chrome.windows.create({type:'popup',url:chrome.runtime.getURL('review.html#demo')});
      },url)]);
      await review.locator('#text').waitFor();
      assert.equal(await review.locator('#text').inputValue(),'Public list');
      const title = review.locator('#pageTitle');
      assert.equal(await title.inputValue(),'Public list & contacts');
      if (!include) {
        await title.fill('');
        // Chrome requires a genuine toolbar click for captureVisibleTab. Feed the
        // same synthetic page's JPEG into the real masking and preview code.
        const jpeg = await ctx.pages()[0].screenshot({type:'jpeg'});
        await review.evaluate(data => { chrome.tabs.captureVisibleTab = async () => data; },
          'data:image/jpeg;base64,'+jpeg.toString('base64'));
        await review.click('#capture');
        await review.locator('#crop').waitFor();
        await review.uncheck('#includeTables');
        assert.equal(await review.locator('#crop').isVisible(),false);
        await review.click('#capture');
        await review.locator('#crop').waitFor();
        const point = await ctx.pages()[0].locator('td').first().boundingBox();
        const pixel = await review.locator('#preview').evaluate((canvas,{x,y}) =>
          [...canvas.getContext('2d').getImageData(x+1,y+1,1,1).data],point);
        assert.deepEqual(pixel,[32,45,60,255]);
        await review.click('#discard');
      }
      await review.click('#manual summary');
      await review.fill('#code',url+'/chat#pair='+'a'.repeat(48));
      review.on('dialog',dialog => dialog.accept());
      await review.click('#share');
      await review.locator('aside').waitFor();
      const {body,origin} = approvals.at(-1);
      assert.match(origin,/^chrome-extension:\/\/[a-p]{32}$/);
      assert.equal(body.origin,url);
      assert.equal(body.title,include ? 'Public list & contacts' : '');
      assert.equal(body.text,'Public list');
      if (include) assert.deepEqual(body.tables[0],[['Apples','42']]);
      else assert.deepEqual(body.tables,[]);
      const site = ctx.pages()[0];
      if (!include) {
        await review.uncheck('#autoScroll');
        await review.locator('#step').waitFor({timeout:9000});
        assert.equal(await site.evaluate(()=>scrollY),0);
        await review.click('#decline');
      }
      await review.waitForFunction(()=>document.querySelector('#activity').textContent.length>0,null,{timeout:9000});
      assert.equal(await site.evaluate(()=>scrollY),include?180:0);
      const done = review.waitForResponse(r => r.url().endsWith('/companion'));
      await review.click('#pause');
      await done;
      await review.close();
    }
    assert.deepEqual(decisions,[false,true]);
    assert.equal(approvals.length,2);
    assert.equal(stopped,2);
  } finally {
    await ctx.close();
  }
});
