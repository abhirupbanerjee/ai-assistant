// Real MV3 extension, isolated profile. All requests intercepted except in the
// explicit live smoke test, which has no credentials and never pairs.
const {chromium} = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const start = 'https://www.facebook.com/marketplace/';
const nassau = start+'108293835866657/vehicles/?exact=false&radius=65';

async function setup(t,live=false) {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(),'desktop-search-'));
  t.after(() => fs.rmSync(ext,{recursive:true,force:true}));
  fs.cpSync('extensions/browser-companion',ext,{recursive:true});
  const file = path.join(ext,'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file,'utf8'));
  // Stand in for the toolbar click granting access to this origin.
  manifest.host_permissions = ['https://www.facebook.com/*'];
  if (!live) manifest.host_permissions.push('https://assistant.test/*');
  fs.writeFileSync(file,JSON.stringify(manifest));
  const ctx = await chromium.launchPersistentContext('',{
    executablePath:process.env.TEST_CHROME_PATH,headless:true,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-background-networking']
  });
  t.after(()=>ctx.close());
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const page = ctx.pages()[0];
  async function open(url) {
    await page.goto(url,{waitUntil:'domcontentloaded'});
    if (live) await page.locator('a[href*="/marketplace/item/"]').first().waitFor({timeout:15000});
    const [review] = await Promise.all([ctx.waitForEvent('page'),worker.evaluate(async url=>{
      const tab = (await chrome.tabs.query({})).find(t=>t.url===url);
      await chrome.storage.session.set({test:{id:tab.id,windowId:tab.windowId,url:tab.url}});
      await chrome.windows.create({type:'popup',url:chrome.runtime.getURL('review.html#test')});
    },page.url())]);
    review.setDefaultTimeout(7000);
    await review.fill('#fromYear','2014');
    await review.fill('#toYear','2018');
    await review.fill('#limit','3');
    return review;
  }
  return {ctx,page,open};
}

test('supervised Nassau collection, exclusions, review and interruption', {timeout:45000}, async t=>{
  const {ctx,open,page} = await setup(t);
  const visits=[], posts=[];
  const card = (id,title)=>'<a href="/marketplace/item/'+id+'/?ref=private">'+title+'</a><br>';
  await ctx.route('**/*',async route=>{
    const request = route.request(), url = request.url();
    if (url.startsWith('chrome-extension:')) return route.continue();
    if (url==='https://assistant.test/api/browser-sessions/companion') {
      const body = request.postDataJSON();
      posts.push(body);
      return route.fulfill({json:body.action==='inspect'?{origin:'https://www.facebook.com',recipient:'test'}:{id:'test',secret:'test'}});
    }
    visits.push(url);
    const html = body=>route.fulfill({contentType:'text/html',body});
    if (url===start || url===nassau) return html('<input type="password"><div style="height:4000px">'+
      card(1,'BSD3,700<br>2014 Toyota Aqua')+card(2,'2013 Nissan')+card(1,'BSD3,700<br>2014 Toyota Aqua')+card(3,'BSD 7500')+
      '<a href="https://external.test/marketplace/item/6/">2016 Other</a>'+
      '<a href="/marketplace/item/7/delete">2017 Other</a><div hidden>'+card(8,'2018 Hidden')+'</div></div>'+
      '<script>window.onscroll=()=>document.body.insertAdjacentHTML("beforeend",'+JSON.stringify(card(4,'2018 Honda Fit'))+')</script>');
    if (url===start+'item/3/') return html('<main><h1>2019 Kia</h1>Listed in Nassau</main>');
    if (url===start+'item/1/' || url===start+'item/4/') return html(
      '<main><h1>'+(url.endsWith('1/')?'2014 Toyota Aqua':'2018 Honda Fit')+'</h1>BSD 7500<div>Listed in Nassau, NP</div>'+
      '<button onclick="location.href=\'/send\'">Message</button><div>Details</div><div>52,000 km, good condition, one owner <button onclick="this.parentElement.append(\'needs brakes 242-555-1234 or 5552678\')">See more</button></div>'+
      '<div hidden>private</div><div>Seller information</div><div>Private seller</div></main>');
    return route.abort();
  });
  const review = await open(start);
  await review.selectOption('#area','nassau');
  await review.click('#run');
  await review.locator('#text').waitFor({timeout:18000}).catch(async e=>{throw Error(await review.locator('body').innerText()+e);});
  assert.deepEqual(visits,[start,nassau,...[1,4,3].map(id=>start+'item/'+id+'/')]);
  assert.equal(posts.length,0);
  const text = await review.inputValue('#text');
  assert.match(text,/BSD3,700 2014 Toyota Aqua/);
  assert.match(text,/2018 Honda Fit/);
  assert.match(text,/52,000 km/);
  assert.match(text,/needs brakes/);
  assert.doesNotMatch(text,/2019|2013|private|555-1234|5552678|ref=|external|message/i);
  assert.equal(await review.locator('#extras').isVisible(),false);
  await review.fill('#text',text.replaceAll('Honda','Edited'));
  await review.fill('#code','https://assistant.test/chat#pair='+'a'.repeat(48));
  review.on('dialog',d=>d.accept());
  await review.click('#share');
  await review.locator('aside').waitFor();
  assert.deepEqual(posts.map(p=>p.action),['inspect','approve']);
  assert.deepEqual(posts[1].tables,[]);
  assert.equal(posts[1].image,undefined);
  assert.equal(posts[1].text,text.replaceAll('Honda','Edited'));
  await review.click('#pause');
  await review.close();
  const cancelled = await open(start);
  await cancelled.click('#run');
  await cancelled.locator('#log li').first().waitFor();
  await cancelled.click('#cancel');
  await cancelled.waitForTimeout(1200);
  assert.equal(page.url(),start);
  assert.equal(await cancelled.locator('#share').isVisible(),false);
  await cancelled.close();
  const blocked = await open(start);
  await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div role="dialog"><input type="password"></div>'));
  await blocked.click('#run');
  await blocked.getByText(/Private or blocked/).waitFor();
  await blocked.getByText(/Sign in or complete/).waitFor({timeout:12000});
  assert.equal(await blocked.locator('#share').isVisible(),false);
  await blocked.close();
  const interrupted = await open(start);
  await interrupted.click('#run');
  await interrupted.locator('#log li').first().waitFor();
  await page.goto(nassau);
  await interrupted.getByText(/Sharing stopped/).waitFor();
  assert.equal(await interrupted.locator('#share').isVisible(),false);
  assert.equal(posts.filter(p=>p.action==='approve').length,1);
});

test('public Nassau search without sharing',{skip:process.env.LIVE_MARKETPLACE!=='1',timeout:150000},async t=>{
  const {open,page}=await setup(t,true);
  // Simulate the operator dismissing an optional prompt in the public view.
  const closePrompt = async () => {
    const close=page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).first();
    if (await close.isVisible()) await close.click({timeout:1500}).catch(()=>{});
  };
  const review=await open(nassau);
  await review.fill('#limit','6');
  await closePrompt();
  const interval=setInterval(()=>closePrompt().catch(()=>{}),350);
  t.after(()=>clearInterval(interval));
  await review.click('#run');
  await review.waitForFunction(()=>document.getElementById('cancel').hidden,null,{timeout:110000});
  console.log(await review.locator('#status').innerText(),await review.locator('#log').innerText());
  const text = await review.inputValue('#text');
  console.log(text.split('\n').filter(line=>line.startsWith(start+'item/')).join('\n'));
  assert.ok(text.includes(start+'item/'), 'No readable listing on '+new URL(page.url()).pathname);
});
