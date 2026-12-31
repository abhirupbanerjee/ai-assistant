import test from 'node:test';
import assert from 'node:assert/strict';
import { settings } from './settings';
import { regionNote, reviewReport } from '../site-hosting/review';
import { transitionSite, smokeStatus } from '../site-hosting/lifecycle-policy';

test('only an owner can fork an approved preview, and previous evidence cannot approve it', () => {
  const current = { id:'site', stage:'deploy' as const, live_revision:'live', draft_revision:'old', approved_revision:'old',
    history_json: JSON.stringify([{ action:'smoke_passed', note:'site', revision:'old' }]) };
  assert.equal(smokeStatus(current),'passed');
  assert.throws(() => transitionSite(current, 'annotate','new'),/OWNER/);
  const next = { ...current,...transitionSite(current,'annotate','new',true) };
  assert.equal(next.live_revision,'live');
  assert.equal(next.approved_revision,null);
  assert.equal(smokeStatus(next),'not_run');
  assert.throws(() => transitionSite(next,'approve','old',true),/MISMATCH/);
  assert.throws(() => transitionSite(next,'approve','new',true),/SMOKE_REQUIRED/);
});

test('annotation validates bounds, excludes screenshot bytes and preserves the exact page and revision', () => {
  const region = { x:0,y:20,w:100,h:80,width:100,height:100 };
  const input = {page:'about.html',content:'Move title',image:'secret',region};
  const note = regionNote('source-revision',input);
  assert.match(note,/about.html.*source-revision.*100×80/);
  assert.doesNotMatch(note,/secret/);
  for (const patch of [{x:1},{h:81},{w:0},{y:NaN},{x:0.5},{height:20000}])
    assert.throws(() => regionNote('source',{...input,region:{...region,...patch}}));
});

test('layout report only accepts the fixed viewport set and never passes arbitrary worker fields', () => {
  const views = [[390,844],[768,1024],[1440,900]].map(([width,height]) =>
    ({width,height,jpeg:'/9j/AA==',brokenLinks:0,overflow:false,truncated:false,cookie:'secret'}));
  const data = {status:'reviewed',views,resourceErrors:false,token:'secret'};
  assert.doesNotMatch(JSON.stringify(reviewReport(data)),/secret/);
  assert.throws(() => reviewReport({...data,status:'passed'}));
  assert.throws(() => reviewReport({...data,views:views.slice(1)}));
  views[0].jpeg = 'data:image/svg+xml;base64,...';
  assert.throws(() => reviewReport(data));
});

test('strict admin settings allow only policy keys, bounded quotas, hosts and explicit model IDs', () => {
  const defaults = settings({});
  assert.ok(defaults.readOnly && !defaults.responsiveReview && !defaults.desktopEnabled);
  assert.ok(defaults.comparisonsEnabled && !defaults.schedulesEnabled && !defaults.champEnabled && !defaults.handoffsEnabled && !defaults.devEnabled && !defaults.devDesktopEnabled && !defaults.devSandboxEnabled && !defaults.devAuditsEnabled && !defaults.devWebsitesEnabled && !defaults.devChangesEnabled && !defaults.devGitEnabled);
  const config = {...defaults,allowlist:'*.example.test, example.test',browserModels:'provider/model-v2',apiKey:'secret'};
  assert.doesNotMatch(JSON.stringify(settings(config,true)),/secret/);
  for (const patch of [{retentionDays:0},{dailyBudgetCents:100},{dailyStarts:1.5},{concurrentSessions:0},
    {allowlist:'https://example.test/path?secret'},{desktopEnabled:1},{schedulesEnabled:1},{champEnabled:'yes'},{handoffsEnabled:1},{devEnabled:null},{devDesktopEnabled:1},{devWebsitesEnabled:1},{devAuditsEnabled:1},{devChangesEnabled:'yes'},{devGitEnabled:1},{devSandboxEnabled:'true'},{blockedCategories:[-1]}])
    assert.throws(() => settings({...config,...patch},true));
});

test('CHAMP blocks complete domains without granting general browser access', () => {
  const defaults = settings({});
  assert.equal(defaults.champBlockedHosts, '');
  assert.equal(defaults.champThreatFeed, true);
  assert.equal(settings({...defaults, champThreatFeed:undefined},true).champThreatFeed, true);
  assert.equal(settings({champThreatFeed:false}).champThreatFeed, false);
  const saved = settings({...defaults, champBlockedHosts:'*.Example.Org, example.org https://second.test/', champThreatFeed:false}, true);
  assert.equal(saved.champBlockedHosts, 'example.org, second.test');
  assert.equal(saved.allowlist, '');
  assert.deepEqual(settings(JSON.parse(JSON.stringify(saved))), saved);
  for (const champBlockedHosts of ['*', 'org', 'site.test/path', 'site.test:443', 'foo..org', 'host@name.org', 4])
    assert.throws(() => settings({...defaults, champBlockedHosts}, true));
  assert.throws(() => settings({...defaults, champThreatFeed: 'false'}, true));
});
