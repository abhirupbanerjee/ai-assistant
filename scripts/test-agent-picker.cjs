// Browser-only fixtures. No requests leave the local Chromium session.
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');

async function smoke() {
  const contents = `
 import {createRoot} from 'react-dom/client';
 import {useState,useRef} from 'react';
 import {useDraftPersistence} from './src/hooks/useDraftPersistence';
 import {useSpecialists,commandKeys,CommandChips} from './src/components/chat/SpecialistPicker';
 import Admin from './src/components/admin/SpecialistAdmin';
 import Panel from './src/components/chat/SpecialistPanel';
 function Draft(){
 const [message,edit]=useState('');
 const scope=location.search||'owner';
 const s=useSpecialists(message,'my-thread',undefined,false,edit);
 const creating=useRef(false);
 const draft=useDraftPersistence('my-thread',message,edit,{scope,creating,debounceMs:5,specialist:s.chosen,restoreSpecialist:s.restore});
 return <><textarea value={message} onChange={e=>edit(e.target.value)}/>{s.picker}
 <CommandChips commands={commandKeys(message,new Set(['report']),3)} message={message} edit={edit}/>
 <button onClick={()=>{s.clear();edit('');draft.clearDraft()}}>Submit fixture</button></>;
 }
 function Picker(){const s=useSpecialists('research','thread');return <>{s.picker}<output>{s.selection?.id}</output></>}
 createRoot(document.body).render(location.pathname==='/draft'?<Draft/>:location.pathname==='/admin'?<Admin/>:location.pathname==='/dev'?<Panel surface="dev" target={{head:'test'}} onUse={s=>document.title=s}/>:<Picker/>);`;
  const script = buildSync({
    stdin: { contents, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true,
    write: false,
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [],
      writes = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const proposal = ['tpl-business-analyst', 'tpl-researcher', 'tpl-solution-architect', 'tpl-fact-checker'];
    const option = {
      kind: 'agent',
      id: 'tpl-researcher',
      name: 'Research Analyst',
      version: '1.1',
      members: ['tpl-researcher'],
      models: ['primary'],
      description: 'Find sources',
      maxTokens: 64000,
    };
    await page.route('**/*', (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      const reply = (json) => route.fulfill({ json });
      if (req.method() === 'POST') writes.push(req.postDataJSON());
      if (path === '/api/admin/agent-teams')
        return reply({
          canClassify: true,
          teamsEnabled: true,
          champEnabled: true,
          models: [
            {
              id: 'primary',
              maxOutput: 128000,
              name: 'Primary',
              tier: 'unclassified',
              legacy: 'unclassified',
              catalog: 'unclassified',
              tools: true,
            },
            { id: 'other', name: 'Other', maxOutput: 8192 },
          ],
          agents: [
            {
              ...option,
              members: undefined,
              model_id: 'primary',
              enabled: true,
              auto_fallback: true,
              surfaces: ['chat'],
              max_tokens: 64000,
              output_tokens: writes.find((w) => w.kind === 'agent')?.outputTokens ?? null,
            },
            ...proposal
              .filter((id) => id !== option.id)
              .map((id) => ({
                ...option,
                id,
                name: id,
                surfaces: ['chat'],
                max_tokens: 64000,
                model_id: 'primary',
                enabled: true,
              })),
          ],
          teams: [
            {
              id: 'proposal',
              name: 'Proposal Development',
              initial_calls: writes.findLast((w) => w.kind === 'team')?.initialCalls ?? 6,
              revision_calls: writes.findLast((w) => w.kind === 'team')?.revisionCalls ?? 3,
              max_revisions: writes.findLast((w) => w.kind === 'team')?.maxRevisions ?? 2,
              max_run_tokens: writes.findLast((w) => w.kind === 'team')?.runTokens ?? 128000,
              version: 1,
              members: proposal,
              surfaces: ['chat'],
            },
          ],
          rules: {},
        });
      if (path === '/api/agents/runs')
        return reply({
          rows: [
            {
              id: 'run',
              name: 'Review',
              step: 5,
              member_position: 3,
              status: 'failed',
              revision: 2,
              revision_limit: 2,
              prior_calls: 8,
              model_calls: 3,
              call_limit: 12,
              token_limit: 48000,
              run_used: 3000,
              failure_code: 'revision_limit',
              requested_action: 'loop_back',
              has_finding: true,
            },
          ],
        });
      if (
        path === '/api/agents/runs/run' &&
        new URL(req.url()).searchParams.get('threadId') === 'thread' &&
        new URL(req.url()).searchParams.get('step') === '5'
      )
        return reply({ reason: 'Verify evidence', finding: 'Earlier draft retained' });
      if (path === '/api/chat/agents')
        return reply({ options: [option], rules: { 'agent:tpl-researcher': 'research' } });
      if (path === '/api/agents/assist')
        return reply({
          cards: [
            { agentId: option.id, agentName: option.name, artifact: { content: 'Test approved findings' } },
          ],
        });
      if (path.startsWith('/api/')) return reply({ rows: [] });
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' });
    });
    async function open(path) {
      await page.goto('https://fixture.test/' + path);
      await page.addScriptTag({ content: script });
    }
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      await open('chat');
      await page.getByText('Suggested agent · Research Analyst').click();
      assert.equal(await page.locator('output').textContent(), option.id);
      await page.getByText('Clear selection').click();
      await page.getByRole('button', { name: 'Agents & teams', exact: true }).click();
      await page.getByText('Run history').click();
      await page.getByText('Revision 2 / 2').waitFor();
      await page.getByText('Calls 11 / 12 · 1 left (3 this step)').waitFor();
      await page.getByText('The team reached its revision limit.').waitFor();
      await page.getByText('Review step details').click();
      await page.getByText('Verify evidence').waitFor();
      await page.getByText('Earlier draft retained').waitFor();
      await page.getByText('Run history').click();
      await page.getByLabel('Search agents and teams').fill('sources');
      await page.getByText('Find sources', { exact: true }).click();
      assert.equal(await page.locator('output').textContent(), option.id);
    }
    await open('draft');
    await page.locator('textarea').fill('/report research');
    await page.getByText('Suggested agent · Research Analyst').click();
    await page.getByText('@ Agent · Research Analyst').waitFor();
    await open('draft?other-user');
    assert.equal(await page.locator('textarea').inputValue(), '');
    await open('draft');
    await page.getByText('@ Agent · Research Analyst').waitFor();
    await page.getByRole('button', { name: 'Remove command /report' }).click();
    assert.equal(await page.locator('textarea').inputValue(), 'research');
    await page.getByText('@ Agent · Research Analyst').waitFor();
    await page.getByText('Submit fixture').click();
    await open('draft');
    await page.getByRole('button', { name: 'Agents & teams', exact: true }).waitFor();
    assert.equal(await page.locator('textarea').inputValue(), '');
    console.log(
      'Draft reload, per-account isolation, separate command removal and clearing after send passed',
    );
    assert.equal(writes.length, 0);
    await open('admin');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByText('Create team').click();
    const firstStep = page.getByRole('combobox', { name: 'Step 1' });
    await firstStep.waitFor();
    const budget = page.getByLabel('Token budget per team run');
    const initial = page.getByLabel('Initial calls', { exact: true });
    const extra = page.getByLabel('Additional calls per revision', { exact: true });
    assert.equal(await initial.inputValue(), '6');
    assert.equal(await extra.inputValue(), '3');
    await page.getByText('Initial · 6 → Revision 1 · 9 → Revision 2 · 12').waitFor();
    assert.equal(await budget.inputValue(), '500000');
    assert.equal(await budget.getAttribute('max'), '2000000');
    assert.equal(await budget.getAttribute('min'), '1000');
    await firstStep.selectOption(proposal[0]);
    await page.getByRole('combobox', { name: 'Step 2' }).selectOption(proposal[1]);
    await page.getByText(/Configured 500,000 · Effective 128,000/).waitFor();
    await page.getByText(/Member limits cap this team at 128,000/).waitFor();
    for (const [preset, value] of [
      ['128K', '128000'],
      ['250K', '250000'],
      ['500K', '500000'],
      ['1M', '1000000'],
      ['2M', '2000000'],
    ]) {
      const select = page.getByRole('button', { name: preset, exact: true });
      await select.click();
      assert.equal(await budget.inputValue(), value);
      assert.equal(await select.getAttribute('aria-pressed'), 'true');
    }
    assert.equal(writes.length, 0);
    await page.getByRole('button', { name: 'Commands', exact: true }).click();
    await page.getByRole('heading', { name: 'Commands', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Agents', exact: true }).click();
    await page.getByText('Configure', { exact: true }).first().click();
    const output = page.getByLabel('Maximum output tokens per call');
    await page.getByText(/Up to 4,096 output tokens/).waitFor();
    await output.fill('16384');
    await page.getByText(/Up to 16,384 output tokens/).waitFor();
    await page.getByRole('combobox', { name: 'Primary model' }).selectOption('other');
    await page.getByText(/Up to 8,192 output tokens.*Limited by/).waitFor();
    await page.getByLabel(/Auto fallback if/).uncheck();
    await page.getByText('Save version').click();
    await page.getByText(/Saved. Existing/).waitFor();
    assert.equal(writes[0].modelId, 'other');
    assert.equal(writes[0].outputTokens, 16384);
    assert.equal(writes[0].maxTokens, 64000);
    await open('admin');
    await page.getByRole('button', { name: 'Agents', exact: true }).click();
    await page.getByText('Configure', { exact: true }).first().click();
    assert.equal(await output.inputValue(), '16384');
    assert.equal(writes[0].autoFallback, false);
    await page.getByText('Test lab').click();
    await page.getByText('Run paid comparison').waitFor();
    assert.equal(writes.length, 1);
    await page.getByRole('button', { name: 'Model capabilities' }).click();
    const tier = page.getByLabel('Tier for primary');
    await tier.selectOption('swarm_limited');
    await page.getByText('Discard edits').click();
    assert.equal(await tier.inputValue(), 'unclassified');
    await tier.selectOption('swarm_full');
    await page.getByText('Save classifications').click();
    await page.getByText(/Classifications saved/).waitFor();
    assert.deepEqual(writes[1], {
      kind: 'capabilities',
      changes: [{ id: 'primary', catalog: 'unclassified', legacy: 'unclassified', tier: 'swarm_full' }],
    });
    await open('dev');
    await page.getByLabel('Choose an agent or team').selectOption({ index: 1 });
    await page.getByText('Run review').click();
    await page.getByText('Add to change plan').click();
    assert.match(await page.title(), /approved findings/);
    assert.equal(writes.length, 3);
    await open('admin');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByText('Proposal Development output limits').click();
    assert.equal(await page.getByText(/Shared teams .*Proposal Development/).count(), 4);
    await page.getByText('Apply 16,384 to all four agents').click();
    await page.getByText(/All four output limits saved/).waitFor();
    assert.deepEqual(writes[3], { kind: 'proposal-output', versions: Array(4).fill(option.version) });
    await page.getByText('Edit', { exact: true }).click();
    await page.getByText('Add “consulting proposal” suggestion').click();
    assert.equal(await page.getByLabel(/Suggest for these phrases/).inputValue(), 'consulting proposal');
    assert.equal(writes.length, 4);
    const revisions = page.getByLabel('Maximum revision rounds');

    assert.equal(await revisions.inputValue(), '2');
    assert.deepEqual(await revisions.locator('option').evaluateAll((opts) => opts.map((o) => o.value)), [
      '0',
      '1',
      '2',
    ]);
    assert.equal(await budget.inputValue(), '128000');
    for (const invalid of ['', '0', '1.5', '13']) {
      await initial.fill(invalid);
      assert(await page.getByText('Save version').isDisabled());
    }
    await initial.fill('8');
    for (const invalid of ['', '-1', '0.5', '7']) {
      await extra.fill(invalid);
      assert(await page.getByText('Save version').isDisabled());
    }
    await extra.fill('0');
    assert(await page.getByText('Save version').isEnabled());
    await extra.fill('4');
    await revisions.selectOption('1');
    await page.getByText('Initial · 8 → Revision 1 · 12', { exact: true }).waitFor();
    for (const invalid of ['', '999', '1000.5', '2000001']) {
      await budget.fill(invalid);
      assert(await page.getByText('Save version').isDisabled());
      await page.getByText('Enter 1,000 to 2,000,000 whole tokens.').waitFor();
    }
    await budget.fill('128001');
    assert(await page.getByText('Save version').isEnabled());
    await budget.fill('48000');
    await page.getByText('Save version').click();
    await page.getByText(/Saved. Existing/).waitFor();
    assert.equal(writes[4].maxRevisions, 1);
    assert.equal(writes[4].initialCalls, 8);
    assert.equal(writes[4].revisionCalls, 4);
    assert.equal(writes[4].runTokens, 48000);
    await page.getByText('Edit', { exact: true }).click();
    assert.equal(await revisions.inputValue(), '1');
    assert.equal(await budget.inputValue(), '48000');
    await page.getByRole('button', { name: '2M', exact: true }).click();
    await page.getByText(/Configured 2,000,000 · Effective 256,000/).waitFor();
    await page.getByText('Save version').click();
    await page.getByText(/Saved. Existing/).waitFor();
    assert.equal(writes[5].runTokens, 2000000);
    await open('admin');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByText(/Configured 2,000,000 · Effective 256,000/).waitFor();
    await page.getByText('Edit', { exact: true }).click();
    assert.equal(await budget.inputValue(), '2000000');
    assert.equal(await initial.inputValue(), '8');
    assert.equal(await extra.inputValue(), '4');
    console.log('Call-limit preview, validation, save, reload and receipt display passed');
    assert.equal(await revisions.inputValue(), '1');
    console.log('500K default, live member limits, presets, manual validation and 2M save/reload passed');
    assert.deepEqual(errors, []);
    console.log(
      'Desktop, phone, explicit approval, admin primary and Auto fallback, Dev review handoff passed',
    );
  } finally {
    await browser.close();
  }
}
smoke().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
