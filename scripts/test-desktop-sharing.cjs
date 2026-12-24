// Exercise the production composer with isolated desktop API responses.
const assert = require('node:assert/strict');
const run = require('./test-phone-chat.cjs');

async function sharing({page, message, click, hasTouch}) {
  if (hasTouch) {
    await page.setViewportSize({width:390, height:844});
    await page.locator('[data-phone-chat]').waitFor();
  } else {
    await page.locator('[data-desktop-composer]').waitFor();
  }
  let approved = false, requests = 0;
  const button = name => page.getByRole('button', {name});
  await page.route('**/api/browser-sessions/desktop', route => {
    const {action, id} = route.request().postDataJSON();
    switch (action) {
      case 'pair': return route.fulfill({json:{id:'test-grant', code:'a'.repeat(48)}});
      case 'status':
        assert.equal(id,'test-grant');
        requests++;
        return approved
          ? route.fulfill({json:{origin:'https://example.test',expires:Date.parse('2026-12-22T14:05:00Z')}})
          : route.fulfill({status:403,json:{error:'No live share'}});
      case 'revoke': return route.fulfill({json:{ok:true}});
      default: return route.fallback();
    }
  });
  await page.getByPlaceholder('Ask anything').waitFor();
  await message.fill('Start a test thread.');
  await click('Send message');
  await page.locator('.streaming-live').waitFor();
  await page.evaluate(()=>window.done());
  await message.fill('Read the shared tab.');
  await click('Chat options');
  await page.getByText('Tools & sources',{exact:true}).click();
  await page.getByRole('combobox',{name:'Interactive browser'}).selectOption('desktop');
  await click('Share tab');
  await button('Copy pairing link').waitFor();
  await page.keyboard.press('Escape');
  await button(/Waiting for tab approval/).waitFor();
  assert.equal(await button(/Tab sharing active/).count(),0);
  assert.equal(await button('Send message').isEnabled(),false);
  if (!hasTouch) await message.press('Enter');
  assert.equal(await message.inputValue(),'Read the shared tab.');
  assert.equal(await page.evaluate(()=>window.turns.length),1);
  approved = true;
  await button(/Tab sharing active/).waitFor();
  assert.ok(requests > 0);
  assert.equal(await button('Send message').isEnabled(),true);
  await click('Send message');
  await page.locator('.streaming-live').waitFor();
  assert.equal(await page.evaluate(()=>window.turns[1].desktopGrant),'test-grant');
  await page.evaluate(()=>window.done());
  await message.fill('Draft after disconnect.');
  approved = false;
  await button(/Tab sharing stopped/).waitFor({timeout:12000});
  assert.equal(await button('Send message').isEnabled(),false);
  await button(/Tab sharing stopped/).click();
  assert.equal(await button('Focus tab').count(),0);
  await click('Disconnect');
  await button('Disconnect').waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  assert.equal(await message.inputValue(),'Draft after disconnect.');
  assert.equal(await button('Send message').isEnabled(),true);
  // Expire an unapproved link without waiting 15 minutes in real time.
  const tools = page.getByText('Tools & sources',{exact:true});
  if (!await tools.isVisible()) await click('Chat options');
  await tools.waitFor();
  const mode = page.getByRole('combobox',{name:'Interactive browser'});
  if (!await mode.isVisible()) await tools.click();
  await mode.selectOption('desktop');
  await click('Share tab');
  await button('Copy pairing link').waitFor();
  await page.clock.setFixedTime(new Date('2026-12-22T14:14:59Z'));
  const before = requests;
  await page.waitForTimeout(2800);
  assert.ok(requests > before);
  assert.ok(await button('Copy pairing link').isVisible());
  await page.clock.setFixedTime(new Date('2026-12-22T14:15:01Z'));
  await page.getByText(/Sharing stopped[.] Disconnect/).waitFor();
  assert.equal(await button('Copy pairing link').count(),0);
  assert.equal(await button('Focus tab').count(),0);
  assert.equal(await button(/Tab sharing active/).count(),0);
  console.log(hasTouch?'phone':'desktop','pending, approval, send, revocation, disconnect and pairing timeout passed');
}

run(sharing,{sizes:[[1280,850,false],[390,844,true]]}).catch(e=>{console.error(e); process.exitCode=1});
