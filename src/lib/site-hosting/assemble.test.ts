import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareHostedBuild } from './assemble';
import { validateBuild } from './policy';
import { wrapPage } from '../site-gen/renderer/assembler';

const pages = (content: string) => [{slug:'index', title:'Home', content}];
test('hosted shell consumes fragments, not document or landmark wrappers', () => {
  const fragment = `<style>.demo::after{content:'<main>'}</style><!-- <body> --><script>let html='<nav></nav>'</script><p title="<html>">Hi</p>`;
  const build = validateBuild(prepareHostedBuild('Demo', { pages: pages(fragment) }));
  const html = String(build.files['index.html']);
  assert.ok(html.includes(fragment)); assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)/);
  for (const extra of ['<!doctype html>', '<BODY>', '<main>', '<nav>', '<div role="navigation">']) {
    assert.throws(() => prepareHostedBuild('Demo', {pages:pages(extra)}), /PAGES/);
  }
  assert.throws(() => prepareHostedBuild('Demo', {pages:pages(fragment), files:{}}), /NOT_BOTH/);
});
test('raw local assets pass through; downloadable site_gen retains its font policy', () => {
  const files = {
    'index.html':'<!doctype html><html><head><link rel="stylesheet" href="site.css"></head><body><nav>Home</nav><main>Hello</main><script src="site.js"></script></body></html>',
    'site.css':'@font-face{font-family:Local;src:url(local.woff2)}',
    'site.js':'const label = "<nav>";', 'local.woff2':{base64:Buffer.from('wOF2fixture').toString('base64')},
  };
  assert.deepEqual(validateBuild(prepareHostedBuild('Local',{files})).files, files);
  const download = wrapPage('<section>Hello</section>','Home',{themeId:'dashboard',themeName:'Dashboard',siteName:'Demo',pages:[{slug:'index',title:'Home',isActive:true}]},0);
  assert.match(download,/fonts.googleapis.com/);
});
test('advanced Pocket Notes raw build survives unchanged and rejects duplicate shells', () => {
  const source = JSON.parse(readFileSync('docs/examples/pocket-notes.build.json','utf8'));
  const {files,manifest} = validateBuild(prepareHostedBuild('Notes',source));
  assert.deepEqual(files, source.files); assert.equal(manifest.login,true);
  assert.deepEqual(manifest.collections,[{name:'notes',access:'private',seed:[]}]);
  for (const h of Object.values(files)) assert.doesNotMatch(String(h), /fonts\.(googleapis|gstatic)/);
  source.files['about.html'] += source.files['index.html'];
  assert.throws(() => prepareHostedBuild('Notes',source), /ONE_DOCUMENT/);
});
