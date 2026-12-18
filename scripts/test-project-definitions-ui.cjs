// Synthetic data and a local React mount. No server, database or provider.
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');
async function run() {
  const script = buildSync({
    stdin: {
      contents: `
 import {createRoot} from 'react-dom/client';
 import Definitions from './src/app/(workspace)/projects/Definitions';
 const original={term:'first',alias:'K05',state:'approved',kind:'metric',version:1,disputed:true,body:{name:'Seven-day remittance',unit:'%',rule:'Remitted on time',columns:{}}};
 const incoming={...original,state:'conflict',version:2,body:{name:'Betting net win',unit:'B$',rule:'Accepted bets minus payouts',columns:{}}};
 const next={...original,term:'another',alias:'D01',disputed:false,body:{...original.body,executable:{design:2}}};
 const info={files:[{id:'book',name:'Register.xlsx',revision:2}],sites:[{id:'private',name:'Custom preview',linked:true,private_preview:true,draft_revision:'head',version:5}],prototypes:true,reviews:[],integration:{models:['model'],rows:[original,incoming,next],affected:['K05'],bindings:['chat','artifact','output','review','site','monitor'].map(kind=>({kind,target:kind+'-fixture',alias:'K05',version:1,details:{},affected:true})),schedules:[{id:'test',objective:'Sample',state:'active',revision:'pin',last_success:'Verified'}]}};
 window.calls=[];
 createRoot(document.body).render(<Definitions info={info} send={(a,p)=>window.calls.push({a,p})}/>);
 `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 840 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('dialog', (d) => d.accept('WIN05'));
      await page.addScriptTag({ content: script });
      for (const label of ['Chat', 'Document', 'Dev', 'Site', 'CHAMP']) {
        await page.getByText(label + ' · ', { exact: false }).filter({hasText:'Review needed'}).first().waitFor();
      }
      const click = (name) => page.getByRole('button', { name }).click();
      await click('Preview Register.xlsx');
      await click('Show incoming conflicts');
      await page.locator('summary').click();
      assert.match(await page.locator('details').innerText(), /Seven-day remittance/);
      assert.equal(await page.getByRole('button', { name: 'Propose as revision' }).isDisabled(), true);
      await page.getByLabel('Decision reason').fill('Distinct measures');
      await click('Keep under another code');
      assert.equal(await page.getByLabel('Connect an approved definition').locator('option').count(), 2);
      await page.getByLabel('Connect an approved definition').selectOption('another');
      await click('Connect Custom preview');
      await page.getByLabel('Threshold').fill('12');
      await click('Approve metric check');
      const calls = await page.evaluate(() => window.calls);
      assert.deepEqual(
        calls.map((c) => c.a),
        ['proposeDefinitions', 'resolveConflict', 'connectSite', 'bindMonitor'],
      );
      assert.equal(calls[1].p.alias, 'WIN05');
      for (const {p} of calls.slice(2)) {
        assert.equal(p.definitionVersion,1);
        assert.ok(!Object.hasOwn(p,'version'));
      }
      assert.equal(calls[2].p.draft, 'head');
      assert.equal(calls[3].p.threshold, 12);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        'Definition review, conflicting meanings, connection and monitor controls passed at',
        width,
      );
    }
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
