import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright';
import { extract, publicAddress, publicRead } from './public-read';

test('public reads reject private addresses and unapproved destinations before fetching',async()=>{
  assert.equal(publicAddress('93.184.216.34'),true);
  for (const ip of ['::1','127.0.0.1','192.168.1.1','172.16.0.1','169.254.169.254','168.63.129.16','100.64.0.1','10.0.0.1','0.0.0.0']) {
    assert.equal(publicAddress(ip),false);
  }
  const nonce=randomUUID();
  const signal=new AbortController().signal;
  const request=(url:string)=>publicRead({url,nonce,term:''},['approved.test'],signal);
  for(const url of ['https://elsewhere.test/','http://approved.test/','https://approved.test:9000/']) {
    assert.deepEqual(await request(url),{nonce,status:'failed'});
  }
  await assert.rejects(request('https://approved.test/?secret'));
});

const executablePath=process.env.TEST_CHROMIUM_PATH || chromium.executablePath();
test('offline extraction reads visible text without scripts, stored sessions or form input',
  {skip:!existsSync(executablePath)},async t=>{
    const browser=await chromium.launch({executablePath});
    t.after(()=>browser.close());
    const html='<title>Supplier</title><h1>Catalog</h1><script>document.body.innerHTML="executed"</script>'+
      '<div hidden>hidden price</div><p>Price $10</p><input value="private">';
    assert.deepEqual(await extract(browser,html,'price'),{
      status:'ok',title:'Supplier',heading:'Catalog',excerpt:'Catalog Price $10',
    });
    assert.equal((await extract(browser,html,'missing') as {excerpt:string}).excerpt,'');
    assert.deepEqual(await extract(browser,'<input type="password">',''),{status:'waiting',reason:'login'});
    const linked=await extract(browser,html+'<a href="/approved">go</a><a href="/approved">duplicate</a>'+
      '<a href="https://other.test/">offsite</a><a href="/?token=private">query</a><a rel="nofollow" href="/skip">skip</a>',
      'price','https://approved.test/');
    assert.deepEqual('links' in linked && linked.links,['https://approved.test/approved']);
    const fragment=await extract(browser,'<a href="#lost">Lost</a><a href="#ok">OK</a><main id="ok">Page</main>', '',undefined,true);
    assert.equal('missingFragments' in fragment && fragment.missingFragments,1);
    assert.doesNotMatch(JSON.stringify(fragment),/#lost/);
    assert.equal(browser.contexts().length,0);
  });
