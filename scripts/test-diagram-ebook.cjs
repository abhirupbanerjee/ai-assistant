// Usage: node scripts/test-diagram-ebook.cjs <saved-ebook.html>
// Mount an existing artifact in the real workspace with local, intercepted APIs.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const run = require('./test-phone-chat.cjs');
const body = fs.readFileSync(process.argv[2]);
const out = process.env.DIAGRAM_PREVIEWS;
const rows = [];
if (out) fs.mkdirSync(out, { recursive: true });
run(async ({ page, message, click, hasTouch }) => {
  const { width, height } = page.viewportSize();
  await page.route('**/ebook.html', route => route.fulfill({contentType:'text/html', body}));
  await message.fill('Open the saved Suriname one-stop shop ebook.');
  await click('Send message');
  await page.waitForFunction(() => !!window.deck);
  await page.evaluate(() => {
    window.deck({filename:'Suriname.html',fileType:'html',downloadUrl:'/ebook.html'});
    window.done();
  });
  const iframe = page.locator('iframe[title*="Suriname"]');
  if (!await iframe.isVisible()) {
    const open = page.getByRole('button',{name:'Open in canvas',exact:true});
    await open.or(iframe).first().waitFor();
    if (!await iframe.isVisible()) await open.click();
  }
  await iframe.waitFor();
  const frame = iframe.contentFrame();
  const boxes = frame.locator('.diagram-svg-container[data-ready]');
  await boxes.nth(3).waitFor({state:'attached'});
  const button = (root,name) => root.getByRole('button',{name, exact:true});
  const press = b => hasTouch ? b.tap() : b.click();
  async function measure(stage) {
    await boxes.first().evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(()=>resolve()))));
    const metrics = await boxes.evaluateAll(nodes => nodes.map(box => {
      const svg = box.querySelector('svg');
      const rect = svg.getBoundingClientRect(), parent = box.getBoundingClientRect();
      const v = svg.viewBox.baseVal;
      return {
        pane:[innerWidth,innerHeight], original:[v.width,v.height],
        drawing:[rect.width,rect.height], box:[box.clientWidth,box.clientHeight],
        overflow:[box.scrollWidth-box.clientWidth,box.scrollHeight-box.clientHeight],
        inside:rect.left >= parent.left-1 && rect.top >= parent.top-1 && rect.right <= parent.right+1 &&
          rect.bottom <= parent.bottom+1 && rect.left >= -1 && rect.right <= innerWidth+1 &&
          rect.height <= innerHeight && Math.abs(rect.width-rect.height*v.width/v.height)<1,
      };
    }));
    console.log(width,stage,metrics[0].pane,metrics.map(m=>m.drawing.map(Math.round)));
    assert.equal(metrics.length,4);
    for (const m of metrics) {
      assert.ok(m.inside && m.drawing.every(n=>n>0),JSON.stringify(m));
      assert.deepEqual(m.overflow,[0,0]);
    }
    rows.push({width,height,stage,metrics});
    if (out) fs.writeFileSync(path.join(out,'ebook.json'),JSON.stringify(rows,null,2));
    return metrics[0].pane[0];
  }
  const initial = await measure('opened');
  const block = boxes.first().locator('svg').first();
  const architecture = await block.evaluate(svg => ({
    heights: [...svg.querySelectorAll('g.node > rect:not(.composite)')].map(r => r.height.baseVal.value),
    links: svg.querySelectorAll('path.flowchart-link').length,
    bidirectional: svg.querySelectorAll('path.flowchart-link[marker-start][marker-end]').length,
  }));
  assert.equal(architecture.heights.length, 8);
  assert.equal(new Set(architecture.heights).size, 1);
  assert.equal(architecture.links, 7);
  assert.equal(architecture.bidirectional, 3);
  const snap = async name => {
    if (out) await page.screenshot({path:path.join(out,width+'-'+name+'.png')});
  };
  // Only scroll the document to each figure. No pan or Fit action.
  for(let i=0;i<4;i++) {
    const box = boxes.nth(i);
    await box.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    const rect = await box.locator('svg').first().boundingBox();
    const pane = await iframe.boundingBox();
    assert.ok(rect.y >= pane.y-1 && rect.y+rect.height <= pane.y+pane.height+1,JSON.stringify({rect,pane}));
    await snap('figure-'+(i+1));
  }
  if (!hasTouch) {
    const divider = page.getByRole('separator',{name:'Resize artifacts'});
    const drag = async (offset,stage) => {
      const b = await divider.boundingBox();
      const x = b.x+b.width/2, y = b.y+b.height/2;
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x+offset,y,{steps:12});
      await page.mouse.up();
      return measure(stage);
    };
    const narrow = await drag(260,'narrow');
    assert.ok(narrow < initial);
    await snap('narrow');
    assert.ok(await drag(-330,'wide') > narrow);
    await page.setViewportSize({width,height:height-175});
    await measure('shorter');
    await page.setViewportSize({width,height});
    await measure('taller');
  }
  const first = frame.locator('.diagram-card').first();
  await press(button(first,'Enlarge diagram'));
  assert.ok(await boxes.first().evaluate(e=>e.scrollWidth>e.clientWidth));
  await press(button(first,'Full screen'));
  const dialog = frame.locator('dialog[open]');
  await dialog.waitFor();
  await button(page,'Return to document').waitFor();
  assert.equal(await measure('expanded'),width);
  await snap('expanded');
  await press(button(dialog,'Zoom in'));
  await press(button(dialog,'Fit diagram'));
  await measure('reset');
  await press(width === 390 ? button(page,'Return to document') : button(dialog,'Close full screen'));
  await dialog.waitFor({state:'detached'});
  await button(page,'Return to document').waitFor({state:'hidden'});
  await measure('closed');
},{sandboxedPreview:true, initialText:'Here is the saved ebook.', sizes:[[1280,720,false],[390,844,true],[320,568,true]]})
.catch(e=>{console.error(e);process.exitCode=1;});
