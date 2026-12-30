// Run from the checkout with node scripts/test-chat-edit-ui.cjs.
const assert = require('node:assert/strict');
const run = require('./test-phone-chat.cjs');
run(async ({ page, open, responses, message, click }) => {
  const chat = responses['/api/threads/one'];
  const options = [{ id: 1, name: 'Finance', slug: 'finance' }, { id: 2, name: 'Research', slug: 'research' }];
  const width = page.viewportSize().width;
  const single = width === 320;
  responses['/api/user/categories'] = { categories: options };
  let lastPatch, reject = true;
  await page.route('**/api/threads?*', route => route.fulfill({ json: { threads: [chat], total: 1 } }));
  await page.route('**/api/threads/one*', route => {
    const req = route.request();
    if (req.url().endsWith('?edit=1')) return route.fulfill({ json: { ...chat, selection: { options, single }, version: 'v1' } });
    if (req.method() !== 'PATCH') return route.fallback();
    lastPatch = req.postDataJSON();
    if (reject) return route.fulfill({status:409,json:{error:'Wait for the reply.'}});
    if (lastPatch.categoryIds) chat.categories = options.filter(c => lastPatch.categoryIds.includes(c.id));
    if (lastPatch.title) chat.title = lastPatch.title;
    return route.fulfill({ json: chat });
  });
  const edit = () => page.getByRole('button', {name: /^Edit chat:/}).first().click();
  const dialog = page.getByRole('dialog', {name: 'Edit chat', exact: true});
  const name = dialog.getByLabel('Chat name');
  const save = dialog.getByRole('button', {name: 'Save changes'});
  await click('Recent chats');
  await click('Workshop agenda');
  await message.fill('Keep my draft');
  await click('Recent chats');
  await edit();
  await name.fill('  ');
  assert(await save.isDisabled());
  await name.fill('  Annual review  ');
  await dialog.getByLabel('Finance').check();
  await dialog.getByRole('note').waitFor();
  assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  if (process.env.WORKSPACE_PREVIEWS) await page.screenshot({path:process.env.WORKSPACE_PREVIEWS+'/edit-'+width+'.png'});
  await save.click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await name.inputValue(), '  Annual review  ');
  reject = false;
  await save.click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(lastPatch,{version:'v1',title:'Annual review',categoryIds:[1]});
  await page.getByRole('button',{name:/Finance \(1\)/i}).waitFor();
  await click('Close menu');
  assert.equal(await message.inputValue(),'Keep my draft');
  if (width > 768) {
    await page.getByText('Annual review',{exact:true}).waitFor();
    await click('Chat options');
    await page.getByText('Category · Finance',{exact:true}).waitFor();
  }
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await click('Send message');
  await page.waitForFunction(() => window.turns.length === 1);
  assert.equal(await page.evaluate(() => window.turns[0].activeCategoryId), 1);
  await page.evaluate(() => {
    window.streamEvent({type:'done', messageId:'answer', userMessageId:'question', threadId:'one'});
    window.closeStream();
  });
  await open('/chat');
  await click('Recent chats');
  await edit();
  await name.waitFor();
  assert.equal(await name.inputValue(), 'Annual review');
  assert(await dialog.getByLabel('Finance').isChecked());
  await name.fill('Discard');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await edit();
  await dialog.getByLabel('Research').check();
  await save.click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(lastPatch,{version:'v1',categoryIds:single?[2]:[1,2]});
  if (!single) {
    await edit();
    await click('Clear selection');
    await save.click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(lastPatch,{version:'v1',categoryIds:[]});
    await page.getByRole('button',{name:/^Chats \(1\)/i}).waitFor();
  }
  await edit();
  await name.fill('Name only');
  await save.click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(lastPatch,{version:'v1',title:'Name only'});
  console.log('PASS edit, retry, regroup, reload, cancel, draft and title only',width);
}, {sizes:[[1280,850,false],[390,844,true],[320,568,true]]}).catch(error=>{console.error(error);process.exitCode=1});
