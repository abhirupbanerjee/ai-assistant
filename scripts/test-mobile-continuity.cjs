// Real components, controlled SSE and an independently advancing status endpoint.
// Run with the same TEST_CHROMIUM_PATH as test-phone-chat.cjs.
const assert = require('node:assert/strict');
const run = require('./test-phone-chat.cjs');
const scenarios = [
  'silent-phone',
  'silent-laptop',
  'lock',
  'switch',
  'stalled',
  'offline',
  'discard',
  'stop',
  'failure',
  'before-send',
  'finished-away',
  'duplicate',
  'final-read-retry',
  'new-chat',
  'stalled-tool',
  'lost-storage',
  'late-stop',
];
let n = 0;

run(
  async ({ page, open, click, message, responses }) => {
    const scenario = scenarios[n++];
    const silent = scenario.startsWith('silent-');
    const revision = scenario === 'lock' || scenario === 'discard';
    const panel = label => page.getByRole('button', {name: label}).first();
    const operations = page.getByRole('heading', {name:'Operations', exact:true});
    const activity = {
      phase: 'tools',
      skills: [{name:'Policy analysis',triggerReason:'category'}],
      operationLog: [{timestamp:1,category:'rag',message:'Searching vector database'}],
      toolsExecuted: [{callId:'one',name:'web_search',startTime:2,displayName:'Search evidence',status:'running'}],
    };
    const thread = responses['/api/threads/one'];
    const text = 'Review implementations worldwide';
    let checks = 0,
      stops = 0,
      posts = 0;
    const clock = () => new Date().toISOString();
    const hide = async (hidden) =>
      page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (hidden ? 'hidden' : 'visible'),
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await page.locator(scenario === 'silent-laptop' ? '[data-desktop-composer]' : '[data-phone-chat]').waitFor();
    if (scenario === 'before-send') {
      await page.route('**/api/threads', async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await page.waitForTimeout(1500).catch(() => {});
        await route.fulfill({ json: thread }).catch(() => {});
      });
      await message.fill(text);
      await click('Send message');
      await hide(true);
      await open('/chat');
      await click('Restore draft');
      assert.equal(await message.inputValue(), text);
      console.log('PASS', scenario);
      return;
    }
    await page.exposeFunction('recordSend', () => {
      posts++;
    });
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (path, ...args) => {
        if (path === '/api/chat/stream') window.recordSend();
        return original(path, ...args);
      };
    });
    let online = true;
    await page.route('**/api/threads/one/run?*', (route) => {
      checks++;
      if (!thread.chatRun) return route.fulfill({ json: { run: null } });
      assert.equal(new URL(route.request().url()).searchParams.get('submission'), thread.chatRun.submissionId);
      return route.fulfill(online ? { json: { run: thread.chatRun } } : { status: 503, json: {} });
    });
    await page.route('**/api/chat/stop', (route) => {
      assert.equal(route.request().postDataJSON().submissionId, thread.chatRun.submissionId);
      stops++;
      if (scenario === 'late-stop') {
        thread.messages.push({ role: 'assistant', id: 'final', content: 'Saved before Stop', timestamp: clock() });
        Object.assign(thread.chatRun, { state: 'completed', status: 'Completed', version: 5, answerId: 'final' });
        return route.fulfill({ status: 200, headers: { 'X-Chat-Run-State': 'completed' } });
      }
      Object.assign(thread.chatRun, { state: 'cancelled', status: 'Stopped', version: 5 });
      return route.fulfill({ status: 202 });
    });
    await message.fill(text);
    await click('Send message');
    await page.waitForFunction(() => !!window.streamEvent);
    const [{ submissionId }] = await page.evaluate(() => window.turns);
    thread.messages = [{ id: 'prompt', role: 'user', content: text, timestamp: clock() }];
    thread.chatRun = {
      threadId: 'one',
      submissionId,
      messageId: 'prompt',
      state: 'running',
      answerId: null,
      version: 3,
      status: 'Consulting · Step 4 of 7',
      updatedAt: clock(),
    };
    await page.evaluate((scenario) => {
      if (scenario !== 'finished-away')
        window.streamEvent({ type: 'user_message_saved', progressVersion: 1, messageId: 'prompt', threadId: 'one' });
      if (scenario === 'stalled-tool')
        window.streamEvent({
          type: 'tool_start',
          progressVersion: 3,
          callId: 'tool',
          name: 'research',
          displayName: 'Finding sources',
        });
      else if (scenario === 'switch') window.chunk('A partial response');
      else
        window.streamEvent({
          type: 'specialist',
          progressVersion: 3,
          state: 'step_started',
          step: 4,
          total: 7,
          name: 'Consulting',
          revision: 0,
          runId: 'run',
        });
    }, scenario);
    await message.fill('Question for later');
    if (silent) {
      await page.getByText(thread.chatRun.status, {exact:true}).first().waitFor();
      // Keep the reader open, with no focus, visibility, resume or online events.
      // Only the existing background status check can reveal this new step.
      const before = checks;
      Object.assign(thread.chatRun, {version: 4, status: 'Consulting · Step 5 of 7', activity});
      await page.getByText(thread.chatRun.status, {exact:true}).first().waitFor({timeout: 4600});
      assert(checks > before);
      await panel(thread.chatRun.status).click();
      await operations.waitFor();
      assert.equal(await page.getByText('Search evidence', {exact:true}).count(), 1);
      await panel(thread.chatRun.status).click();
      // A fresh live update must immediately supersede the poll. A subsequent
      // read of the older snapshot must not move the UI back to step 5.
      await page.evaluate(() => window.streamEvent({
        type: 'specialist', progressVersion: 5, state: 'step_started', step: 6, total: 7,
        name: 'Consulting', revision: 0, runId: 'run',
      }));
      const next = page.getByText('Consulting · Step 6 of 7', {exact:true}).first();
      await next.waitFor({timeout: 1500});
      await page.waitForResponse(r => r.url().includes('/api/threads/one/run?'), {timeout: 4500});
      await page.waitForTimeout(150);
      assert(await next.isVisible());
      assert.equal(await page.getByRole('button', { name: 'Stop generation' }).count(), 1);
      thread.messages.push({role:'assistant',id:'final',content:'The verified final report',timestamp:clock()});
      Object.assign(thread.chatRun, {version: 6, state:'completed', status:'Completed', answerId:'final'});
      await page.getByText('The verified final report', {exact:true}).waitFor({timeout: 4600});
      assert.equal(await page.getByText('The verified final report', {exact:true}).count(), 1);
      assert.equal(await message.inputValue(), 'Question for later');
      assert.equal(posts, 1);
      assert.equal(stops, 0);
      console.log('PASS', scenario, checks, 'status reads, live update and stale poll');
      return;
    }
    if (scenario === 'lock') {
      await panel(thread.chatRun.status).click();
      await operations.waitFor();
    }
    await hide(true);
    const client = await page.context().newCDPSession(page);
    if (scenario === 'lock') {
      await client.send('Page.setWebLifecycleState', { state: 'frozen' });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await client.send('Page.setWebLifecycleState', { state: 'active' });
    }
    if (scenario === 'new-chat') {
      await hide(false);
      await click('New chat');
      await page.getByText(text, { exact: true }).waitFor({ state: 'hidden' });
      await open('/chat');
      await message.waitFor();
      assert.equal(await page.getByText(text, { exact: true }).count(), 0);
      assert.equal(stops, 0);
      console.log('PASS', scenario);
      return;
    }
    if (scenario === 'finished-away') {
      thread.messages.push({ role: 'assistant', id: 'final', content: 'Finished while away', timestamp: clock() });
      Object.assign(thread.chatRun, { state: 'completed', answerId: 'final', version: 5, status: 'Completed' });
      await page.route('**/api/threads/one', (route) => route.fulfill({ json: { ...thread, chatRun: null } }));
      await open('/chat');
      await page.getByText('Finished while away', { exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector('[aria-label="Stop generation"]'));
      await page.getByText('Unconfirmed prompt').waitFor({ state: 'hidden' });
      assert.equal(await page.getByText('Finished while away', { exact: true }).count(), 1);
      assert.equal(posts, 1);
      assert.equal(stops, 0);
      assert.equal(await message.inputValue(), 'Question for later');
      console.log('PASS', scenario);
      return;
    }
    if (scenario === 'duplicate')
      await page.evaluate(() =>
        window.streamEvent({
          type: 'error',
          code: 'ALREADY_SUBMITTED',
          message: 'Already submitted',
          recoverable: false,
        }),
      );
    else if (!scenario.startsWith('stalled'))
      await page.evaluate((s) => (s === 'switch' ? window.closeStream() : window.dropStream()), scenario);
    await page.waitForTimeout(80);
    const stage = revision ? 'Business Analyst · Step 1 of 3' :
      scenario === 'switch' ? 'Writing the report' : 'Consulting · Step 5 of 7';
    Object.assign(thread.chatRun, { version: 4, status: stage });
    if (revision) thread.chatRun.activity = activity;
    if (scenario === 'offline') online = false;
    if (scenario === 'lost-storage') {
      const url = new URL(page.url());
      assert.equal(url.searchParams.get('thread'), 'one');
      await page.evaluate(() => sessionStorage.clear());
      await open(url.pathname + url.search);
    } else if (scenario === 'discard' || scenario === 'stop') await open('/chat');
    else await hide(false);
    if (!online) {
      await page.getByText('Reconnecting…', { exact: false }).first().waitFor();
      online = true;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    }
    await page.getByText(stage, { exact: true }).first().waitFor({ timeout: 3000 });
    assert.equal(stops, 0);
    assert.equal(await page.getByText('A partial response', { exact: true }).count(), 0);
    await page.getByText(text, { exact: true }).first().waitFor();
    if (revision) {
      // A frozen reader keeps its open panel. A discarded page can reopen it.
      if (scenario === 'discard') await panel(stage).click();
      await operations.waitFor({timeout:2000});
      await page.getByText('Policy analysis', {exact:true}).waitFor();
      assert.equal(await page.getByText('Search evidence', {exact:true}).count(), 1);
      const revised = stage + ' · Revision 1';
      activity.handover = {from:'Reviewer',to:'Business Analyst',revision:1,revising:true,summary:''};
      activity.operationLog.push({timestamp:3,category:'agent',message:'Reviewer requested another pass'});
      Object.assign(activity.toolsExecuted[0], {status:'success',duration:120});
      Object.assign(thread.chatRun, {version:5, status:revised});
      await panel(revised).waitFor({timeout:4800});
      await page.getByText('Revision 1 requested', {exact:true}).waitFor();
      await page.getByText('Reviewer requested another pass', {exact:true}).waitFor();
      assert.equal(await panel(revised).getAttribute('aria-expanded'), 'true');
      assert.equal(await page.getByText('Search evidence', {exact:true}).count(), 1);
      assert.equal(await page.getByText('Searching vector database', {exact:true}).count(), 1);
      assert.equal(await page.getByText('No additional processing details').count(), 0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth), false);
      // Operation-only changes during a long step must be visible too.
      activity.operationLog.push({timestamp:4,category:'llm',message:'Verifying evidence'});
      thread.chatRun.version = 6;
      await page.getByText('Verifying evidence', {exact:true}).waitFor({timeout:4800});
      assert.equal(await page.getByText('Searching vector database', {exact:true}).count(), 1);
      await panel(revised).click();
      await operations.waitFor({state:'hidden'});
    }
    if (scenario === 'late-stop') {
      await click('Stop generation');
      await page.getByText('Saved before Stop', { exact: true }).waitFor();
      assert.equal(await page.getByText('Stopped', { exact: true }).count(), 0);
      assert.equal(stops, 1);
    } else if (scenario === 'stop') {
      await click('Stop generation');
      await page.getByText('Stopped', { exact: true }).first().waitFor();
      assert.equal(stops, 1);
    } else if (scenario === 'failure') {
      Object.assign(thread.chatRun, { version: 5, state: 'failed', status: 'Consulting stopped at step 5.' });
      await page.getByText('Consulting stopped at step 5.', { exact: true }).waitFor();
    } else {
      if (scenario === 'final-read-retry') {
        await page.route('**/api/threads/one', (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
      }
      thread.messages.push({
        role: 'assistant',
        id: 'final',
        content: 'The verified final report',
        timestamp: clock(),
      });
      Object.assign(thread.chatRun, { version: 7, status: 'Completed', state: 'completed', answerId: 'final' });
      if (scenario === 'final-read-retry')
        await page.getByText('Reconnecting…', { exact: false }).first().waitFor({ timeout: 5000 });
      await page.getByText('The verified final report', { exact: true }).waitFor({ timeout: 5200 });
      assert.equal(await page.getByText('The verified final report', { exact: true }).count(), 1);
      assert.equal(stops, 0);
    }
    assert.equal(posts, 1);
    if (scenario !== 'lost-storage') assert.equal(await message.inputValue(), 'Question for later');
    assert.equal(await page.getByRole('button', { name: 'Stop generation' }).count(), 0);
    console.log('PASS', scenario, checks, 'status reads');
  },
  { sizes: scenarios.map(s => s === 'silent-laptop' ? [1366, 820, false] : [390, 844, true]), initialText: '' },
).catch((e) => {
  console.error(scenarios[n - 1], e);
  process.exitCode = 1;
});
