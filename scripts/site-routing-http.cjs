// Companion to test-site-routing.sh. Never seed a caller-provided registry.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { join, dirname } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vm = require('node:vm');

const root = dirname(process.cwd());
assert.match(root, /^\/tmp\/site-routing\.[a-zA-Z0-9]+$/);
assert.equal(process.env.DATA_DIR, join(root, 'data'));
assert.deepEqual(fs.readdirSync(process.env.DATA_DIR), []);
const app = 'ai.example.test', live = `notes.${app}`, preview = `preview--${live}`;
const secret = () => randomBytes(32).toString('hex');
Object.assign(process.env, { NODE_ENV: 'production', SITE_HOSTING_ENABLED: 'true', SITE_BASE_URL: `https://${app}`,
  NEXTAUTH_URL: `https://${app}`, NEXTAUTH_SECRET: secret(), SITE_SIGNING_SECRET: secret() });
const { saveSiteBuild } = require('./src/lib/site-hosting/store');
const { makePreviewToken } = require('./src/lib/site-hosting/tokens');
const { initializeSiteDatabase, provisionSiteUser } = require('./src/lib/db/compat/site-runtime');

async function server(enabled, test) {
  const probe = http.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  // Next normalizes 127.0.0.1 to localhost in NextURL. Use the same
  // loopback spelling for its listener origin so the rewrite stays internal.
  const child = spawn(process.execPath, ['--dns-result-order=ipv4first', 'node_modules/next/dist/bin/next', 'start', '-H', 'localhost', '-p', String(port)],
    { env: { ...process.env, SITE_HOSTING_ENABLED: String(enabled) }, stdio: 'ignore' });
  const closed = once(child, 'close');
  const request = (host, path, { cookie, body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method,
      headers: { host, ...(cookie && { cookie }), ...(body !== undefined && { origin: `https://${host}`, 'content-type': 'application/json' }), ...headers } }, res => {
      let text = ''; res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.setTimeout(10000, () => req.destroy(Error('HTTP timeout')));
    req.on('error', reject).end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    for (let i = 0; i < 100; i++) {
      try { await request(app, '/privacy-policy'); break; } catch (e) { if (child.exitCode !== null || i === 99) throw e; await delay(100); }
    }
    await test(request);
  } finally { child.kill(); await closed; }
}
function content(r, status, type) {
  assert.equal(r.status, status); assert.equal(r.headers['content-type']?.split(';')[0], type); return r.text;
}
const json = (r, status = 200) => JSON.parse(content(r, status, 'application/json'));
function cookie(r, name, sameSite) {
  const value = r.headers['set-cookie']?.find(c => c.startsWith(`__Host-site-${name}=`));
  assert.ok(value, `missing ${name} cookie`);
  const attrs = value.split('; ').slice(1).map(s => s.toLowerCase());
  for (const attr of ['secure', 'httponly', 'path=/', `samesite=${sameSite}`]) assert.ok(attrs.includes(attr), attr);
  assert.ok(!attrs.some(s => s.startsWith('domain='))); return value.split(';')[0];
}
async function assistant(request) {
  assert.match(content(await request(app, '/privacy-policy'), 200, 'text/html'), /Privacy Policy/);
  const protectedRoute = await request(app, '/chat');
  assert.equal(protectedRoute.status, 307);
  const redirect = new URL(protectedRoute.headers.location, `https://${app}`);
  assert.equal(redirect.pathname, '/auth/signin'); assert.equal(redirect.searchParams.get('callbackUrl'), '/chat');
  assert.equal((await request(app, '/api/site-runtime/notes')).status, 404);
}
// Exercise the actual form script returned by HTTP; never render server bodies.
async function checkForm(html, response, expected) {
  const form = {}, error = {}, location = { href: '' };
  vm.runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    document: { getElementById: id => id === 'login' ? form : error }, FormData: Map, location, fetch: async () => response });
  await form.onsubmit({ preventDefault() {} });
  assert.equal(error.textContent, expected); assert.equal(location.href, '');
}
async function main() {
  const id = randomUUID(), credentials = { username: 'visitor', password: secret() };
  const draft = await saveSiteBuild(id, { files: { 'index.html': 'Draft home', 'about.html': 'Draft about', 'assets/style.css': 'body{color:navy}' },
    login: true, collections: [{ name: 'notes', access: 'private', seed: [] }] });
  const release = await saveSiteBuild(id, { files: { 'index.html': 'Live home' } });
  initializeSiteDatabase(id, draft.manifest, draft.revision); initializeSiteDatabase(id, release.manifest);
  await provisionSiteUser(id, credentials.username, credentials.password, draft.revision);
  const assets = v => ({ 'index.html':'Other site', 'app.js':`// ${v}`, 'style.css':`/* ${v} */` });
  const other = randomUUID(), otherRelease = await saveSiteBuild(other, { files: assets('one') });
  initializeSiteDatabase(other, otherRelease.manifest);
  fs.writeFileSync(join(process.env.DATA_DIR, 'registry.json'), JSON.stringify([
    { id, subdomain: 'notes', draft_revision: draft.revision, live_revision: release.revision, paused: false },
    { id: other, subdomain: 'second', draft_revision: otherRelease.revision, live_revision: otherRelease.revision, paused: false }
  ]), { flag: 'wx' });
  await server(true, async request => {
    await assistant(request);
    assert.equal(json(await request(preview, '/'), 403).code, 'PREVIEW_LINK_REQUIRED');
    const redirect = await request(preview, '/?__preview=' + makePreviewToken(id, draft.revision));
    assert.equal(redirect.status, 307); assert.equal(redirect.headers.location, `https://${preview}/`);
    const capability = cookie(redirect, 'preview', 'lax');
    const visit = (path, options) => request(preview, path, { cookie: capability, ...options });
    const page = content(await visit('/'), 401, 'text/html'); assert.match(page, /Sign in to this website/);
    assert.deepEqual(json(await visit('/__site/me')), { authenticated: false, preview: true });
    const bad = await visit('/__site/login', { body: { ...credentials, password: 'wrong' } });
    assert.equal(json(bad, 401).code, 'INVALID_SITE_CREDENTIALS');
    await checkForm(page, new Response(bad.text, { status: 401, headers: { 'content-type': 'application/json' } }), 'Invalid username or password.');
    for (const status of [200, 401, 502]) await checkForm(page, new Response('<html>do not display</html>', { status, headers: { 'content-type': 'text/html' } }), 'The sign-in service did not respond as expected. Please try again.');
    const login = await visit('/__site/login', { body: credentials }); assert.deepEqual(json(login), { success: true });
    const session = capability + '; ' + cookie(login, 'session', 'strict');
    const signed = (path, options) => visit(path, { cookie: session, ...options });
    assert.deepEqual(json(await signed('/__site/me')), { authenticated: true, preview: true });
    assert.equal(content(await signed('/'), 200, 'text/html'), 'Draft home');
    assert.equal(content(await signed('/assets/style.css'), 200, 'text/css'), 'body{color:navy}');
    assert.equal(content(await signed('/about'), 200, 'text/html'), 'Draft about');
    const editor = content(await signed('/about?__edit=1'), 200, 'text/html');
    assert.ok(editor.includes('Edit in chat') && editor.includes('page=about.html') && editor.includes(draft.revision));
    assert.ok(!editor.includes('__preview') && !editor.includes(capability));
    assert.equal((await request(preview, '/about?__edit=1')).status, 403);
    const conflict = { 'x-hosted-site-path': '/', 'x-site-subdomain': 'second' };
    assert.equal(content(await signed('/about?__site_path=/', { headers: conflict }), 200, 'text/html'), 'Draft about');
    assert.equal(json(await signed('/api/site-runtime/second?__site_path=/', { headers: conflict }), 404).code, 'PAGE_NOT_FOUND');
    assert.equal(content(await request(live, '/', { cookie: session, headers: conflict }), 200, 'text/html'), 'Live home');
    assert.equal(content(await request(`second.${app}`, '/'), 200, 'text/html'), 'Other site');
    const notes = '/__site/data/notes', data = { note: 'routing proof' };
    assert.deepEqual(json(await signed(notes)), { records: [] });
    assert.equal(json(await signed(notes, { method:'PUT', body:{data} }), 405).code, 'METHOD_NOT_ALLOWED');
    assert.equal(json(await signed(notes, { body:{id:null,data} }), 400).code, 'INVALID_RECORD_ID');
    assert.equal(json(await signed(notes, { body: { data }, headers: { origin: `https://${live}` } }), 403).code, 'ORIGIN_DENIED');
    const saved = json(await signed(notes, { body: { data } })); assert.equal(typeof saved.id, 'string');
    assert.deepEqual(saved, { id: saved.id, record: { id: saved.id, data } });
    const changed = { note: 'edited' };
    const updated = json(await signed(notes, { body: { id: saved.id, data: changed } }));
    assert.deepEqual(updated, { id: saved.id, record: { id: saved.id, data: changed } });
    assert.deepEqual(json(await signed(notes)), { records: [updated.record] });
    const logout = await signed('/__site/logout', { body: {} }); assert.deepEqual(json(logout), { success: true });
    assert.ok(cookie(logout, 'session', 'strict').endsWith('='));
    assert.deepEqual(json(await signed('/__site/me')), { authenticated: false, preview: true });
    assert.equal(json(await signed(notes), 401).code, 'SITE_LOGIN_REQUIRED');
    console.log('PASS HTTP: preview, login form, sessions, notes, files, host/path isolation, assistant routes (hosting on)');
    // Rebuild the same test project, without changing its live revision. A fresh
    // preview must not inherit the old capability, account, session or notes.
    const fixture = require('./pocket-notes.build.json');
    const next = await saveSiteBuild(id, fixture);
    initializeSiteDatabase(id, next.manifest, next.revision);
    const registry = join(process.env.DATA_DIR, 'registry.json');
    const rows = JSON.parse(fs.readFileSync(registry, 'utf8'));
    rows.find(row => row.id === id).draft_revision = next.revision;
    fs.writeFileSync(registry, JSON.stringify(rows));
    assert.equal(json(await signed('/'),403).code,'PREVIEW_LINK_REQUIRED');
    const fresh = cookie(await request(preview, '/?__preview=' + makePreviewToken(id, next.revision)), 'preview', 'lax');
    const signIn = () => request(preview, '/__site/login', {cookie:fresh, body:credentials});
    assert.equal(json(await signIn(),401).code,'INVALID_SITE_CREDENTIALS');
    await provisionSiteUser(id, credentials.username, credentials.password, next.revision);
    const freshSession = fresh + '; ' + cookie(await signIn(),'session','strict');
    const newVisit = path => request(preview,path,{cookie:freshSession});
    assert.deepEqual(json(await newVisit(notes)),{records:[]});
    for (const [path,file] of [['/','index.html'],['/about','about.html']]) {
      assert.equal(content(await newVisit(path),200,'text/html'),fixture.files[file]);
    }
    assert.equal(content(await request(live,'/'),200,'text/html'),'Live home');
    // This HTTP fixture models registry pointer changes; the PG suite drives real owner actions.
    const site = `second.${app}`, staged = `preview--${site}`, row = rows.find(r => r.id === other);
    async function assetTags(host, capability, v, revision, old = {}) {
      const tags = {};
      for (const [file,type] of [['app.js','text/javascript'],['style.css','text/css']]) {
        const read = tag => request(host,'/'+file,{cookie:capability,headers:tag ? {'if-none-match':tag} : {}});
        const response = await read(old[file]);
        assert.equal(content(response,200,type),assets(v)[file]);
        assert.equal(response.headers['cache-control'],'private, no-cache');
        tags[file] = response.headers.etag; assert.ok(tags[file].includes(revision));
        const same = await read(tags[file]); assert.equal(same.status,304); assert.equal(same.text,'');
        assert.equal(same.headers.etag,tags[file]); assert.equal(same.headers['cache-control'],'private, no-cache');
      }
      return tags;
    }
    const previewAccess = async rev => cookie(await request(staged,'/?__preview='+makePreviewToken(other,rev)),'preview','lax');
    const old = await assetTags(site,null,'one',otherRelease.revision);
    await assetTags(staged,await previewAccess(otherRelease.revision),'one',otherRelease.revision);
    const rebuilt = await saveSiteBuild(other,{files:assets('two')});
    initializeSiteDatabase(other,rebuilt.manifest,rebuilt.revision);
    row.draft_revision = rebuilt.revision; fs.writeFileSync(registry,JSON.stringify(rows));
    await assetTags(staged,await previewAccess(rebuilt.revision),'two',rebuilt.revision,old);
    assert.deepEqual(await assetTags(site,null,'one',otherRelease.revision),old);
    row.live_revision = rebuilt.revision; fs.writeFileSync(registry,JSON.stringify(rows));
    const deployed = await assetTags(site,null,'two',rebuilt.revision,old);
    row.live_revision = otherRelease.revision; fs.writeFileSync(registry,JSON.stringify(rows));
    assert.deepEqual(await assetTags(site,null,'one',otherRelease.revision,deployed),old);
    console.log('PASS HTTP: same-path JS/CSS, preview rebuild, live deploy/rollback, 200 and 304 revalidation');
    console.log('PASS HTTP: corrected Pocket Notes files, independent second draft, unchanged live release');
  });
  await server(false, assistant); console.log('PASS HTTP: assistant routes (hosting off)');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
