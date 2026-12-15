import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {auditReport} from './audit-checks';
import {summarize,describe} from './review';
import {cachedScores,grafanaComparison,loadComparison,sourceFor} from './performance';
import * as policy from './load-policy';

test('audit separates static failures, suggestions, regressions, clean evidence and missing coverage',()=>{
  const pins={base:'base',head:'head'};
  const project=summarize({...pins,name:'Test',title:'Review',before:[],after:[],pulls:[],
    checks:{items:[{name:'Build',status:'failed'}]}});
  const file=(path:string,current:string,previous:string|null=null)=>describe({...pins,path,current,previous});
  const {checks}=auditReport(project,[
    file('index.html','<html lang="en"><title>Hi</title>\n<img src="private.png"><a href="#missing">Go</a></html>',
      '<html><img src="private.png" alt=""></html>'),
    file('package.json','{"dependencies":{"example":"latest"}}'),
    file('tsconfig.json','{"compilerOptions":{"strict":true}}'),
    file('module.js','try { work() } catch {}'),
    {...file('hidden.html','<h1>not-for-report</h1>'),redacted:true},
    file('other/package.json','{'),
  ]);
  const find=(name:string)=>checks.find(c=>c.name===name);
  assert.equal(find('Image alternatives')?.comparison,'new');
  assert.equal(find('Image alternatives')?.line,2);
  assert.equal(find('Meta description')?.comparison,'existing');
  assert.ok(checks.some(c=>c.name==='Page language' && c.comparison==='resolved'));
  assert.equal(find('Fragment links')?.status,'review');
  assert.equal(find('Image dimensions')?.status,'review');
  assert.equal(find('Version policy')?.status,'review');
  assert.equal(find('Type checking')?.status,'clear');
  assert.equal(find('Recorded check')?.status,'observed');
  assert.equal(find('Exception handling')?.status,'review');
  assert.equal(checks.filter(c=>c.name==='File coverage' && c.status==='untested').length,2);
  assert.doesNotMatch(JSON.stringify(checks),/private\.png|not-for-report/);
});

test('k6 comparisons require the same load and positive p95, cached scores require the live origin and time',()=>{
  const row=(p95:number,day:number,users=10,duration=90)=>({metrics_json:JSON.stringify({http_req_duration:{p95}}),
    users,duration,created_at:'2026-01-0'+day+'T00:00:00Z'});
  assert.equal(loadComparison([row(97,5),row(20,4,40),row(18,3,10,200),row(0,2),row(84,1)])?.baseline,84);
  assert.equal(loadComparison([row(0,5),row(83,2)]),undefined);
  assert.equal(policy.storedVerdict(row(0,5).metrics_json,true),null);
  assert.equal(policy.storedVerdict(row(400,5).metrics_json,true),null);
  const origin='https://demo.example.test';
  const data=JSON.stringify({data:{pagespeed:{url:origin,strategy:'mobile',scores:{performance:99,accessibility:0,seo:84},
    fetchTime:'2020-01-01T00:00:00Z'}}});
  assert.deepEqual(cachedScores(data,origin,0).map(m=>m.current),[99,84]);
  assert.deepEqual(cachedScores(data,origin,Date.now()),[]);
  assert.deepEqual(cachedScores(data,'https://other.test',0),[]);
});

test('Grafana uses the configured origin and one scoped time series with a day-old baseline',async t=>{
  const env={...process.env},original=globalThis.fetch;
  t.after(()=>{process.env=env;globalThis.fetch=original;});
  const grafana={uid:'prom',label:'Latency',unit:'ms',expression:'fixed'};
  const source={site:'id',org:4,grafana};
  Object.assign(process.env,{DEV_GRAFANA_URL:'https://metrics.example.test',DEV_GRAFANA_TOKEN:'fixture',
    DEV_METRIC_SOURCES:JSON.stringify([source])});
  assert.deepEqual(sourceFor('id',4),source);
  assert.equal(sourceFor('id',null),undefined);
  process.env.DEV_METRIC_SOURCES=JSON.stringify([source,source]);
  assert.equal(sourceFor('id',4),undefined);
  const now=Date.now(),times:number[]=[];
  let invalid=false;
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,'https://metrics.example.test/api/ds/query');
    assert.equal(init?.redirect,'error');
    const body=JSON.parse(String(init?.body));
    assert.equal(body.queries[0].expr,'fixed');
    const at=Number(body.to);times.push(at);
    const frame={schema:{fields:[{type:'time'},{type:'number'}]},data:{values:[[at],[at===now?150:165]]}};
    return Response.json({results:{A:{frames:invalid?[frame,frame]:[frame]}}});
  };
  const sample=await grafanaComparison(grafana,0,now);
  assert.deepEqual(times,[now,now-86400000]);
  assert.equal(sample.current,150);
  assert.equal(sample.baseline,165);
  assert.doesNotMatch(JSON.stringify(sample),/fixture|fixed/);
  invalid=true;
  await assert.rejects(grafanaComparison(grafana,0,now));
});

test('load plans reject broader targets, unapproved paths, coercion and excessive budgets',()=>{
  const config={...policy.loadDefaults,allowedDomains:['qa.example.test','https://stage.example.test/path']};
  const input={url:'https://qa.example.test',users:15,duration:100};
  const check=(changes:object)=>policy.checkedLoadPlan(config,{...input,...changes});
  assert.equal(check({})?.url,input.url+'/');
  assert.ok(check({url:config.allowedDomains[1]}));
  for (const url of ['http://qa.example.test','https://sub.qa.example.test','https://qa.example.test/path',
    'https://qa.example.test:443','https://qa.example.test/?x','https://qa.example.test/#x','https://user@qa.example.test',
    'https://stage.example.test/PATH','https://stage.example.test/foo/../path']) assert.equal(check({url}),undefined);
  for (const value of ['https://127.0.0.1','https://[::1]','https://service.internal','https://*.example.test'])
    assert.equal(policy.approvedTarget(value,[value]),undefined);
  for (const changes of [{users:'15'},{users:51},{users:10.2},{duration:89},{duration:601}]) assert.equal(check(changes),undefined);
});

test('the admin script caps load and redirects and missing or stopped results never pass',async()=>{
  const code=ts.transpileModule(readFileSync('src/lib/tools/loadtest.ts','utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const api={} as typeof import('../tools/loadtest');
  let status='finished';
  const fetchFixture=async(url:string)=>url.includes('query_aggregate')?Response.json({}):Response.json({status});
  new Function('exports','require','fetch',code)(api,(id:string)=>id==='../dev/load-policy'?policy:{},fetchFixture);
  const script=api.generateK6Script(15,100);
  assert.match(script,/maxRedirects: 0/);
  assert.equal(script.match(/abortOnFail: true/g)?.length,2);
  assert.match(script,/p\(95\)<500/);
  assert.match(script,/rate<0\.05/);
  await assert.rejects(api.fetchTestRunMetrics('123','mock','1'),/No usable latency/);
  status='aborted_by_threshold';
  await assert.rejects(api.fetchTestRunMetrics('123','mock','1'),/stopped/);
});
