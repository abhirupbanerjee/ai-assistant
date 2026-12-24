const {chromium} = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const start = 'https://www.facebook.com/marketplace/';
const nassau = start+'108293835866657/vehicles/?exact=false&radius=65';

async function setup(t,live=false,local=false) {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(),'desktop-search-'));
  t.after(() => fs.rmSync(ext,{recursive:true,force:true}));
  fs.cpSync('extensions/browser-companion',ext,{recursive:true});
  const file = path.join(ext,'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file,'utf8'));
  // Stand in for the toolbar click granting access to this origin.
  manifest.host_permissions = ['https://www.facebook.com/*'];
  if (local) manifest.host_permissions.push('http://127.0.0.1/*');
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

module.exports={setup,start,nassau};
