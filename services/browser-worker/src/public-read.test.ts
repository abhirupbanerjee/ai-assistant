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

import { bonfireListings } from './bonfire';
import { renderAllowed, renderPublic } from './champ-render';

test('the Bonfire reader checks public status, filters and sorts the full dataset and discards private fields',()=>{
  const item={ProjectID:'7',ProjectName:'Road works',ReferenceID:'ABC-123',PrivateProjectID:'never-include',
    ProjectStatusID:'2',ProjectVisibilityID:'1',DateClose:'2099-01-01 10:00:00'};
  const read=(projects:unknown,term='')=>bonfireListings(JSON.stringify({success:1,payload:{projects}}),term);
  const result=read({'7':item,'8':{...item,ProjectID:'8',DateClose:'2020-01-01 10:00:00'}});
  assert.equal(result.status,'ok');
  if(result.status==='ok') assert.deepEqual(result.opportunities,[{id:'7',name:'Road works',reference:'ABC-123',closes:'2099-01-01T10:00:00Z'}]);
  assert.doesNotMatch(JSON.stringify(result),/never-include/);
  const found=read({'7':item},'aBc-123');
  const absent=read({'7':item},'sewer');
  assert.ok(found.status==='ok' && result.status==='ok' && absent.status==='ok');
  assert.deepEqual(found.opportunities,result.opportunities);
  assert.deepEqual(absent.opportunities,[]);
  for(const projects of [null,undefined,{'7':{...item,ProjectVisibilityID:'2'}},{'7':{...item,DateClose:'invalid'}},{'7':{...item,ProjectStatusID:'4'}}])
    assert.equal(read(projects).status,'failed');
  assert.equal(bonfireListings('<html>Loading</html>','').status,'failed');
});

test('dynamic reads enforce the host, mode and navigation policy before fetching',async()=>{
  const input={nonce:randomUUID(),url:'https://approved.test/portal/?tab=openOpportunities',term:'',reader:'bonfire'};
  const signal=new AbortController().signal;
  assert.equal((await publicRead(input,['approved.test'],signal)).status,'failed');
  for (const q of ['token=secret','page=1&page=2','tab=x%26token','category=../../','lang=abc&signature=1'])
    await assert.rejects(publicRead({...input,url:'https://approved.test/?'+q},['approved.test'],signal));
  const saved=process.env.CHAMP_RENDER_HOSTS;
  try {
    process.env.CHAMP_RENDER_HOSTS='*.approved.test, render.test';
    assert.equal(renderAllowed(new URL('https://render.test/')),true);
    assert.equal((await publicRead({...input,reader:'rendered'},['approved.test'],signal)).status,'failed');
    assert.equal((await publicRead({...input,reader:'rendered',url:'https://render.test/'},[],signal)).status,'failed');
  } finally {
    if(saved===undefined) delete process.env.CHAMP_RENDER_HOSTS;
    else process.env.CHAMP_RENDER_HOSTS=saved;
  }
});

test('rendering supports bounded same-origin JSON and scripts in an offline isolated context',
  {skip:!existsSync(executablePath)},async t=>{
    const browser=await chromium.launch({executablePath});
    t.after(()=>browser.close());
    const calls:string[]=[];
    const url=new URL('https://approved.test/news');
    const html='<h1>News</h1><p>Loading</p><script src="/news.js"></script>';
    const result=await renderPublic(browser,url,html,'',async (resource,kind)=>{
      calls.push(resource.href);
      if(kind==='script')return {contentType:'text/javascript',body:"fetch('/data').then(x=>x.json()).then(x=>document.querySelector('p').textContent=x.name)"};
      return {contentType:'application/json',body:'{"name":"Notice 91"}'};
    });
    assert.equal(result.status,'ok');
    if(result.status==='ok')assert.match(result.excerpt,/Notice 91/);
    assert.deepEqual(calls,['https://approved.test/news.js','https://approved.test/data']);
    const blocked=await renderPublic(browser,url,'<p>Loading...</p><script>fetch("https://other.test/").catch(()=>{});fetch("/action",{method:"POST"}).catch(()=>{})</script>','',
      async u=>{calls.push(u.href);return undefined;});
    assert.equal(blocked.status,'failed');
    assert.equal(calls.length,2);
    const warning=await extract(browser,'<noscript>Please enable JavaScript</noscript><script>void 0</script>','');
    assert.ok('needsScript' in warning && warning.needsScript);
    assert.equal(browser.contexts().length,0);
  });
