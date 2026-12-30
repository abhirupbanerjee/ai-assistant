import test from 'node:test';
import assert from 'node:assert/strict';
import { viewerControl } from './viewer';
import ExcelJS from 'exceljs';
import { generateXlsx } from '../xlsxgen/xlsx-builder';
import { evidenceSheets, recordEvidence, type BrowserEvidence } from './evidence';
import { preferredBrowserTool, browserMode, routeBrowser, permittedOrigin, coerceAllowlist, publicResearch, webAccess } from './routing';

test('routing respects explicit choices, private intent and no silent fallback', () => {
  assert.equal(browserMode(undefined),'auto');
  assert.equal(browserMode(undefined,false),'off');
  assert.equal(browserMode('auto',false),'off');
  assert.equal(browserMode('cloud',false),'cloud');
  assert.equal(browserMode('desktop',false),'desktop');
  assert.equal(browserMode('unrecognized'),'off');
  assert.equal(routeBrowser('auto',false,'Compare public prices'),'cloud');
  assert.equal(routeBrowser('auto',true,'Read this tab'),'desktop');
  assert.equal(routeBrowser('cloud',false,'Visit the catalogue'),'cloud');
  assert.throws(()=>routeBrowser('auto',false,'Read this tab'));
  assert.throws(()=>routeBrowser('desktop',false,'Compare prices'));
  assert.throws(()=>routeBrowser('off',true,'Inspect'));
  assert.throws(()=>routeBrowser('cloud',false,'Inspect','http://localhost:3000'));
});

test('origin policy requires an explicit allowlist and a second opt-in for private sites', () => {
  const domains = coerceAllowlist('*.example.test, localhost');
  assert.equal(permittedOrigin('https://a.example.test/list?name=red',domains),'https://a.example.test');
  assert.equal(permittedOrigin('http://localhost:3000',domains,true),'http://localhost:3000');
  for (const url of ['http://localhost','https://other.test','file:///tmp/file','https://me@example.test']) {
    assert.throws(()=>permittedOrigin(url,domains));
  }
  assert.throws(()=>permittedOrigin('https://example.test',[]));
});

test('model evidence strips image bytes, preserves sources and produces a readable literal workbook', async () => {
  const store = new Map<string,BrowserEvidence>();
  const obs = {state:'observing' as const,checkpoint:null,aria:[],title:'Offers',url:'https://example.test',
    screenshotDataUrl:'data:image/jpeg;base64,/9j/TEST',revision:'r1',observedAt:'2026-12-14T12:00:00Z',
    tables:[[['Supplier','USD'],['Acme','42'],['=UNTRUSTED()','']]]};
  assert.doesNotMatch(JSON.stringify(recordEvidence(store,obs)),/base64/);
  assert.ok(store.get('r1')?.image);
  assert.throws(()=>evidenceSheets(['r1'],new Map()));
  const other = {...obs,revision:'r2',url:'https://other.test',observedAt:'2026-12-14T12:01:00Z',
    tables:[[['Supplier','USD'],['West','38']]]};
  recordEvidence(store,other);
  const result = await generateXlsx({ filename:'offers.xlsx',sheets:evidenceSheets(['r1','r2'],store) });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  assert.equal(workbook.worksheets[0].getCell('B3').value,'42');
  assert.equal(workbook.worksheets[0].getCell('A4').value,"=UNTRUSTED()");
  assert.equal(workbook.worksheets[0].getCell('A4').formula, undefined);
  assert.equal(workbook.worksheets[0].getCell('B4').value ?? '', '');
  assert.equal(workbook.worksheets[1].getCell('B3').value,'38');
  const sources = workbook.getWorksheet('Browser sources')!;
  assert.equal(sources.getCell('B2').value,obs.url);
  assert.equal(sources.getCell('C2').value,obs.observedAt);
  assert.equal(sources.getCell('B3').value,other.url);
  assert.equal(sources.getCell('C3').value,other.observedAt);
});

test('Auto prefers approved search and extraction tools and excludes private destinations', () => {
  const tools = ['web_search','web_extract','browser_task_start'];
  assert.equal(preferredBrowserTool('Search the web for prices','auto',false,tools),'web_search');
  assert.equal(preferredBrowserTool('Read https://example.test','auto',false,tools),'web_extract');
  assert.equal(preferredBrowserTool('Read http://localhost','auto',false,tools),undefined);
  assert.equal(preferredBrowserTool('Search the web','auto',false,[]),undefined);
  assert.equal(preferredBrowserTool('Read this tab','auto',true,tools),'browser_task_start');
});

test('a private checkpoint never stores model evidence', () => {
  const store = new Map<string,BrowserEvidence>();
  const value = recordEvidence(store,{state:'takeover',checkpoint:'takeover',text:'private',url:'private',aria:[],
    title:'private',revision:'id',screenshotDataUrl:'data:image/jpeg;base64,private'});
  assert.equal(store.size,0);
  assert.doesNotMatch(JSON.stringify(value),/private/);
});

test('viewer controls isolate approvals, file transfers and chat commands',()=>{
  const id = 'bb333333-aaaa-aaaa-aaaa-bbbbbbbbbbbb';
  const approve = {type:'approve',id};
  assert.throws(()=>viewerControl(approve,{},'task'));
  assert.throws(()=>viewerControl(approve,{readOnly:false},null));
  assert.deepEqual(viewerControl({...approve,text:'extra'},{readOnly:false},'task'),approve);
  assert.throws(()=>viewerControl({type:'click',selector:'button'},{readOnly:false},'task'));
  const upload = {type:'upload',id,name:'notes.txt',text:'reviewed'};
  assert.throws(()=>viewerControl(upload,{},'task'));
  assert.throws(()=>viewerControl({type:'download',id},{},'task'));
  assert.throws(()=>viewerControl({...upload,name:'../file.txt'},{fileTransfers:true},'task'));
  assert.deepEqual(viewerControl(upload,{fileTransfers:true},'task'),upload);
});

test('workbook evidence labels a missing observation time and normalizes offsets to UTC',()=>{
  const store=new Map<string,BrowserEvidence>([
    ['x',{source:'https://example.test/',tables:[],captured:''}],
    ['y',{source:'https://example.test/',tables:[],captured:'2026-12-15T18:00:00-05:00'}],
  ]);
  const [sheet]=evidenceSheets(['x','y'],store);
  assert.equal(sheet.rows[0][2],'Unavailable');
  assert.equal(sheet.rows[1][2],'2026-12-15T23:00:00.000Z');
});

test('search intent respects private tasks, browser continuation, explicit opt-outs and local sources', () => {
  for (const message of ['Research country portals', 'Please conduct comparative research on portals',
    'use the search tool','Search the web for government portals','Use Tavily for this', 'do a research on digital services']) {
    assert.equal(publicResearch(message),true,message);
    for (const browserMode of ['auto','desktop','cloud','off'] as const) {
      const access = webAccess({userMessage:message,browserMode});
      assert.equal(access.search,true);
      assert.equal(access.browser,false);
    }
  }
  for (const message of ['Do not research this','Research the uploaded report','Research methodology',
    'Research my account','Research this tab','Review our research plan','Use the browser to research countries',
    'Research on https://localhost','Research government portals using internal sources only']) {
    assert.equal(publicResearch(message),false,message);
  }
  for (const userMessage of ['Read my account','Do not use web search','Use the current tab','Visit https://example.org']) {
    assert.equal(webAccess({userMessage,browserMode:'cloud'}).search,false,userMessage);
  }
  assert.equal(webAccess({userMessage:'Search online',desktopGrant:'owned'}).search,false);
  assert.equal(webAccess({userMessage:'Search online',webSearchEnabled:false}).search,false);
  assert.equal(webAccess({userMessage:'Avoid using the browser'}).browser,false);
});

test('visitor recommendations prefer public search independently of browser selection', () => {
  for (const userMessage of [
    'What are the best places to visit in straw market in nassau',
    'Best places to see in Nassau?', 'What are the top 5 things to do near Bay Street?',
    'Where can I browse in the Straw Market?', 'When is the best time to visit The Bahamas?',
    'Please recommend some places to eat in Nassau', 'Which are the best beaches around Nassau?',
  ]) {
    for (const browserMode of ['auto', 'cloud', 'desktop', 'off'] as const) {
      assert.deepEqual(webAccess({userMessage, browserMode}), {research:true, search:true, browser:false}, userMessage);
      assert.equal(preferredBrowserTool(userMessage, browserMode, false, ['browser_task_start', 'web_search']), 'web_search');
      assert.equal(webAccess({userMessage, browserMode, desktopGrant:'shared'}).search, false);
      assert.equal(webAccess({userMessage, browserMode, webSearchEnabled:false}).search, false);
    }
  }
});

test('navigation needs a browser target, not a verb or a partial word', () => {
  for (const userMessage of [
    'How do I navigate to the Straw Market from the port?', 'Can I browse local crafts there?',
    'I plan to visit Nassau', 'When does the open table discussion start?', 'Open a tablet case',
    'Can I visit a historic site?', 'I plan to visit my family in Nassau',
  ]) assert.equal(webAccess({userMessage}).search, true, userMessage);
  for (const userMessage of [
    'Visit https://example.org', 'Browse example.com/offers', 'Visit the official tourism website',
    'Navigate to Settings', 'Navigate to /orders', 'Go to the login page', 'Browse my history',
    'Open a new tab', 'Use the Cloud browser', 'Visit 192.168.1.1', 'Browse the current page',
    'Browse my files', 'Visit the following URL: https://example.org',
  ]) {
    assert.deepEqual(webAccess({userMessage, browserMode:'auto'}), {research:false, search:false, browser:true}, userMessage);
    assert.equal(webAccess({userMessage, browserMode:'off'}).search, false, userMessage);
  }
});

test('travel wording does not override source restrictions or trigger research for editing tasks', () => {
  const question = 'What are the best places to visit in Nassau?';
  for (const suffix of [' Selected sources only', ' Offline only', ' Do not search the web',
    ' Use this tab', ' Read my account', ' Use the browser', ' Visit https://example.org',
    ' Use only the provided text.', ' Use only the knowledge base.']) {
    const access = webAccess({userMessage:question + suffix});
    assert.equal(access.research, false, suffix);
    assert.equal(access.search, false, suffix);
  }
  for (const message of [question + ' Use the uploaded itinerary.', question + ' Use my notes.',
    question + ' Use only the provided text.', 'Translate: ' + question, 'What are things to do when a server fails?',
    'Where can I go to change my password?', 'What are the best places to visit in the knowledge base?'])
    assert.equal(publicResearch(message), false, message);
});

test('ground public document references without enabling private browser reads', () => {
  const dns = 'Research public standards using Tavily. Do not merge these calls, use browser tools, or use snippets. https://www.rfc-editor.org/rfc/rfc6761.html — what should name resolution APIs do for localhost?';
  const page = 'Comparative research QA for Tavily. Start with one web_search. For RFC 2606 also give the first sentence of the abstract from this page. URLs: https://www.rfc-editor.org/info/rfc2606 https://www.rfc-editor.org/info/rfc9110';
  for (const userMessage of [dns, page, 'Use Tavily to get the title of this page: https://example.org/news',
    'Research the meaning of localhost. https://example.org/dns']) {
    for (const browserMode of ['off','cloud','auto','desktop'] as const) {
      assert.deepEqual(webAccess({userMessage,browserMode}), {research:true, search:true, browser:false});
      assert.equal(webAccess({userMessage,browserMode,desktopGrant:'shared'}).search,false);
      assert.equal(webAccess({userMessage,browserMode,webSearchEnabled:false}).search,false);
      for (const suffix of [' Selected sources only', ' Read my account', ' Inspect this tab', ' Open localhost:8080',
        ' Visit https://localhost/private', ' https://127.0.0.1', ' http://10.0.0.2', ' https://host.internal./',
        ' https://user:password@example.org', ' https://[::1]', ' Use the current tab', ' Do not search online']) {
        assert.equal(webAccess({userMessage:userMessage+suffix,browserMode}).search,false,suffix);
      }
    }
  }
  for (const userMessage of [page.replace('RFC 2606','RFC 9999'), page.replace('abstract','profile'),
    'Research this page with Tavily. Compare https://www.iana.org/',
    'Use Tavily to inspect localhost and https://www.iana.org/', dns.replace('localhost?', 'localhost/admin?'),
    'Research my server. How do DNS resolvers handle localhost? https://www.iana.org/']) {
    assert.equal(webAccess({userMessage}).search,false,userMessage);
  }
  assert.equal(webAccess({userMessage:page,browserSessionId:'active'}).search,false);
  const tools = ['web_search','browser_task_continue'];
  assert.equal(preferredBrowserTool(page,'auto',false,tools,true),'browser_task_continue');
  assert.equal(preferredBrowserTool(page + ' Do not browse.','auto',false,tools,true),undefined);
});
