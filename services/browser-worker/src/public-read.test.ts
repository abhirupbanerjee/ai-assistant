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
    const passive = await renderPublic(browser, url,
      '<h1>Public updates</h1><script defer src="https://static.cloudflareinsights.com/beacon.min.js/v1"></script>' +
      '<script>fetch("/other?_rsc=abc",{headers:{"next-router-prefetch":"1"}}).catch(()=>{})</script>', '',
      async u => {calls.push(u.href); return undefined;});
    assert.equal(passive.status, 'ok');
    if (passive.status === 'ok') assert.match(passive.excerpt, /Public updates/);
    for (const dependency of [
      '<script src="https://static.cloudflareinsights.com/app.js"></script>',
      '<script>fetch("/data?_rsc=abc").catch(()=>{})</script>',
      '<script>fetch("/data?token=abc",{headers:{"next-router-prefetch":"1"}}).catch(()=>{})</script>',
    ]) {
      const missing = await renderPublic(browser, url, '<h1>Public updates</h1>' + dependency, '',
        async u => {calls.push(u.href); return undefined;});
      assert.equal(missing.status, 'failed');
    }
    assert.equal(calls.length, 2);
    const blocked=await renderPublic(browser,url,'<p>Loading...</p><script>fetch("https://other.test/").catch(()=>{});fetch("/action",{method:"POST"}).catch(()=>{})</script>','',
      async u=>{calls.push(u.href);return undefined;});
    assert.equal(blocked.status,'failed');
    assert.equal(calls.length,2);
    const warning=await extract(browser,'<noscript>Please enable JavaScript</noscript><script>void 0</script>','');
    assert.ok('needsScript' in warning && warning.needsScript);
    assert.equal(browser.contexts().length,0);
  });

import { tciPortal } from './tci';

test('TCI verifies every row before filtering and excludes surrounding navigation',
  {skip:!existsSync(executablePath)},async t=>{
    const browser=await chromium.launch({executablePath});
    t.after(()=>browser.close());
    const row=(reference:string,suffix:string,deadline='13 January 2027')=>
      '<tr><th class="list-title"><a href="/publicservice/government-tenders/'+suffix+'">'+
      'EXTENSION OF TIME - TENDER NOTICE: '+reference+', Road   works; Closing: '+deadline+'</a></th></tr>';
    const html=(rows:string)=>'<nav>TENDER NOTICE TR 20/19 '+ 'x'.repeat(600) + '</nav>'+
      '<form class="com-content-category__articles"><table class="com-content-category__table"><tbody>'+
      rows+'</tbody></table></form>';
    const read=(source:string,term='TENDER NOTICE')=>extract(browser,source,term,undefined,false,'tci');
    const rows=Array.from({length:6},(_,i)=>row('TR 26/'+(20+i),'works-'+i)).join('');
    const original=html(rows);
    const added=html(rows+row('TR 26/26','added'));
    const amended=html(rows+row('TR 26/26','amended','27 January 2027'));
    const before=await read(original),next=await read(added),update=await read(amended);
    assert.ok('tenders' in before && 'tenders' in next && 'tenders' in update);
    assert.equal(before.tenders.length,6);
    assert.equal(next.tenders.length,7);
    assert.equal(before.excerpt.length,400);
    assert.equal(before.excerpt,next.excerpt);
    assert.equal(next.excerpt,update.excerpt);
    assert.equal(next.tenders[6].reference,update.tenders[6].reference);
    assert.match(update.tenders[6].notice,/Road works; Closing: 27 January/);
    assert.equal(update.tenders[6].url,tciPortal+'/amended');
    const one=await read(amended,'tr 26/26');
    assert.ok('tenders' in one);
    assert.deepEqual(one.tenders,[update.tenders[6]]);
    const none=await read(original,'missing');
    assert.ok('tenders' in none && !none.tenders.length);
    for (const bad of [html(''),html(rows+row('TR 26/20','duplicate')),html(rows+row('unknown','unknown')),
      html(rows+row('TR 26/99','secret?token=private')),original.replace('/publicservice/','https://elsewhere.test/publicservice/'),
      original+'<div class="pagination"></div>',original+'<a rel="next" href="/other">next</a>',
      html(Array.from({length:201},(_,i)=>row('TR 26/'+i,'notice-'+i)).join('')),original.replace('Road','x'.repeat(1501))])
      assert.deepEqual(await read(bad,'missing'),{status:'failed',reason:'content'});
    assert.deepEqual(await read(original+'<input type="password">'),{status:'waiting',reason:'login'});
    assert.equal(browser.contexts().length,0);
  });

test('the TCI reader requires the approved hostname and exact path',async()=>{
  const request={nonce:randomUUID(),url:tciPortal,term:'',reader:'tci'};
  const signal=new AbortController().signal;
  assert.deepEqual(await publicRead(request,[],signal),{nonce:request.nonce,status:'failed',reason:'host'});
  for (const url of [tciPortal+'/other',tciPortal+'?page=2','https://other.test/'])
    assert.equal((await publicRead({...request,url},['www.gov.tc','other.test'],signal)).status,'failed');
});
