import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generatePage,initialDesign,sampleDesign,proposedFix} from './website-design';
import {prepareHostedBuild} from '../site-hosting/assemble';
import {validateBuild} from '../site-hosting/policy';

test('Generated websites validate as hosted documents and treat brief and section text as data',()=>{
  for (const layout of ['split','center','editorial'] as const) {
    const html=generatePage({name:'News & Arts',brief:'<script>hello()</script>',sections:'News | Read <strong>updates</strong>',design:{...initialDesign,layout}});
    assert.doesNotMatch(html,/<script>|<strong>updates|https?:\/\//);
    assert.match(html,/&lt;script&gt;/);
    assert.match(html,/<details open>/);
    assert.match(html,/name="viewport"/);
    assert.deepEqual(validateBuild(prepareHostedBuild('News',{files:{'index.html':html}})).manifest.files,['index.html']);
  }
});

test('Thumbnail sampling suggests a layout and color without retaining reference content',()=>{
  const data=new Uint8ClampedArray(48*32*4);
  for(let pixel=0;pixel<data.length/4;pixel++) {
    if (pixel%48>24 && pixel%2) data.set([222,84,40,255],pixel*4);
  }
  assert.deepEqual(sampleDesign(data),{layout:'split',dark:true,accent:'#d05020'});
  assert.throws(()=>sampleDesign(data.slice(1)));
});

test('Mobile fixes are proposed once and retain the original page content',()=>{
  const page='<html><head></head><body><nav>News</nav><main>Hello</main></body></html>';
  const fix=proposedFix('index.html',page)!;
  assert.match(fix,/name="viewport"/);
  assert.ok(fix.endsWith(page.slice(page.indexOf('</head>'))));
  assert.equal(proposedFix('index.html',fix),undefined);
  assert.equal(proposedFix('app.js',page),undefined);
});
