import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright';
import { BrowserSessionManager } from './playwright';

const executablePath = process.env.TEST_CHROMIUM_PATH || chromium.executablePath();

test('browser checkpoints, private handback, masked observations and idle expiry', {
  skip: existsSync(executablePath) ? false : 'Install Chromium or set TEST_CHROMIUM_PATH',
  timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.mock.method(chromium, 'launch', async () => browser);
  const manager = new BrowserSessionManager(60000);
  t.after(() => manager.stop());
  await manager.createSession('demo', ['example.test']);
  const page = browser.contexts()[0].pages()[0];
  await page.setContent(`
    <button>Other<em hidden>hidden label</em><em aria-hidden="true">decorative</em></button>
    <button hidden>hidden button</button>
    <div role="group"><textarea>sample field</textarea><div contenteditable role="textbox">editable draft</div></div>
    <select><option>selected value</option></select>
    <button onclick="document.title='submitted'"><span>Place order</span></button>
    <input value="sample">
    <p>Price list</p><p hidden>private draft</p>
    <table><tr><th>Supplier</th><th>USD</th></tr><tr><td>Acme</td><td>42</td></tr></table>
  `);
  const observation = await manager.observe('demo', true);
  assert.notEqual(observation.aria[0].selector, observation.aria[1].selector);
  assert.equal(observation.aria[0].name, 'Other');
  assert.doesNotMatch(JSON.stringify(observation.aria), /hidden label|decorative|hidden button|sample field|editable draft|selected value/);
  assert.ok(observation.screenshotDataUrl);
  assert.match(observation.text!, /Price list/);
  assert.doesNotMatch(observation.text!, /sample|private draft/);
  assert.deepEqual(observation.tables, [[['Supplier','USD'],['Acme','42']]]);
  assert.ok(observation.observedAt && observation.revision);
  assert.notEqual(observation.screenshotDataUrl, await manager.getFrame('demo'));
  assert.equal((await manager.executeAction('demo', { type: 'click', selector: 'button' })).state, 'needs_form_input');
  assert.equal((await manager.executeAction('demo', { type: 'observe' })).checkpoint, null);
  const action = { type: 'click', selector: (await manager.observe('demo',false)).aria.find(node => node.name === 'Place order')!.selector } as const;
  assert.equal((await manager.executeAction('demo', action)).state, 'final_confirm');
  assert.equal((await manager.executeAction('demo', action, true)).success, false);
  assert.equal(await page.title(), '');
  await assert.rejects(manager.resume('demo'));
  const { takeoverEpoch } = await manager.takeover('demo');
  const button = await page.locator('span').boundingBox();
  assert.ok(button);
  const result = await manager.applyHumanInput('demo', [
    { type: 'click', x: button.x + 2, y: button.y + 2 },
  ], takeoverEpoch);
  assert.equal(result.accepted, 1);
  assert.equal(await page.title(), 'submitted');
  await page.setContent('<input type="password">');
  assert.equal((await manager.resume('demo')).state, 'takeover');
  const withheld = await manager.observe('demo', true);
  assert.deepEqual(withheld.aria, []);
  assert.equal(withheld.screenshotDataUrl, undefined);
  await page.setContent('<button>Continue</button>');
  assert.equal((await manager.resume('demo')).state, 'observing');
  assert.equal((await manager.executeAction('demo', { type: 'observe' }, false)).observation?.screenshotDataUrl, undefined);

  await page.setContent('<button>Next</button>'.repeat(205));
  assert.equal((await manager.observe('demo', false)).nextOffset, 200);
  const more = await manager.executeAction('demo', { type: 'observe', offset: 200 });
  assert.equal(more.observation?.aria.length, 5);
  assert.equal(more.observation?.nextOffset, undefined);
  await assert.rejects(manager.executeAction('demo', { type: 'navigate', url: 'https://other.test/' }), /allowed domains/);

  await manager.createSession('idle', ['example.test'], 500);
  const ended = once(manager, 'ended');
  const deadline = manager.expiresAt('idle');
  await manager.getFrame('idle');
  manager.getSnapshot('idle');
  assert.equal(manager.expiresAt('idle'), deadline);
  assert.deepEqual(await ended, ['idle', 'expired']);
  assert.equal(manager.hasSession('idle'), false);
});
