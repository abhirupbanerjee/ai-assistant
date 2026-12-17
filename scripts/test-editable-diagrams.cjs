// Run with node -r tsx/cjs scripts/test-editable-diagrams.cjs on a LibreOffice host.
const assert = require('node:assert/strict');
const { generatePptx } = require('../src/lib/pptxgen/pptx-builder');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'editable-diagrams-'));
console.log('Evidence directory', root);
const events = [
  ['Jan 2027', 'Map requests', 'Log the most common questions.'],
  ['Feb 2027', 'Run a pilot', 'Test with two teams.'],
  ['Mar 2027', 'Review results', 'Compare response times.'],
  ['Apr 2027', 'Launch', 'Open the service to all staff.'],
  ['May 2027', 'Train staff', 'Run weekly office hours.'],
  ['Jun 2027', 'Audit cases', 'Check a sample of closed cases.'],
].map(([date, title, description]) => ({ date, title, description }));
const steps = [
  ['Submit', 'Staff describe the problem.'],
  ['Triage', 'Support checks urgency.'],
  ['Assign', 'A team lead names an owner.'],
  ['Resolve', 'The owner fixes the issue.'],
  ['Confirm', 'Staff verify the fix.'],
  ['Close', 'Support records the outcome.'],
].map(([title, description], i) => ({ number: i + 1, title, description }));
const timeline = (n, orientation, desc = true) => ({
  type: 'timeline',
  title: 'Service desk rollout',
  description: desc ? 'Proposed schedule for the first half of 2027' : undefined,
  timelineData: { events: events.slice(0, n), orientation },
});
const flow = (n, opts = {}) => ({
  type: 'process',
  title: 'How the team handles support requests',
  description: 'Each request has an owner until the issue is resolved',
  processData: { steps: steps.slice(0, n), ...opts },
});
const cases = {
  road4: [timeline(4, 'horizontal')],
  road6: [timeline(6, 'horizontal')],
  vertical4: [timeline(4, 'vertical', false)],
  vertical6: [timeline(6, 'vertical')],
  flow4: [flow(4)],
  flow6: [flow(6)],
  verticalFlow: [flow(4, { orientation: 'vertical', showArrows: false, showNumbers: true })],
  sample: [timeline(4, 'vertical', false), flow(4)],
};

function graphCases() {
  const lanes = ['Requester', 'Manager', 'IT support'];
  const steps = ['Submit form', 'Review request', 'Grant access', 'Check access'].map((title, i) => ({
    title,
    number: i + 1,
    lane: lanes[[0, 1, 2, 0][i]],
  }));
  const edges = [
    { from: 1, to: 2 },
    { from: 2, to: 1, label: 'Revise' },
    { from: 2, to: 3, label: 'Approved' },
    { from: 3, to: 4 },
  ];
  const title = 'Access approval workflow';
  const fork = {
    steps: ['Receive', 'Check ID', 'Check budget', 'Authorize'].map((title, i) => ({
      number: i + 1,
      title,
      kind: ['fork', 'task', 'task', 'join'][i],
    })),
    edges: [
      { from: 1, to: 2 },
      { from: 1, to: 3 },
      { from: 2, to: 4 },
      { from: 3, to: 4 },
    ],
  };
  return {
    verticalLane: { title, type: 'swimlane', swimlaneData: { lanes, steps, edges, orientation: 'vertical' } },
    loop: { title, type: 'process', processData: { steps: steps.map(({ lane, ...s }) => s), edges } },
    fork: { title: 'Parallel approval checks', type: 'process', processData: fork },
    verticalFork: {
      title: 'Parallel approval checks',
      type: 'process',
      processData: { ...fork, orientation: 'vertical' },
    },
    swimlane: { title, type: 'swimlane', swimlaneData: { lanes, steps, edges } },
    graph: { title, type: 'process', processData: { lanes, steps, edges, showArrows: true } },
    owners: {
      title,
      type: 'process',
      processData: {
        steps: steps.map(({ number, lane, title }) => ({
          number,
          title,
          description: number === 2 ? 'Manager can approve or return the form.' : lane,
        })),
      },
    },
    matrix: {
      title,
      type: 'table',
      description: 'If the manager returns the form, the requester revises it and tries again',
      tableData: {
        headers: ['Owner', 'Submit', 'Review', 'Approve', 'Verify'],
        rows: [
          [lanes[0], 'Send form', '', '', 'Test access'],
          [lanes[1], '', 'Approve or return', '', ''],
          [lanes[2], '', '', 'Grant access', ''],
        ],
      },
      evidence: 'Illustrative access request',
    },
  };
}
async function run() {
  const results = {};
  const { owners, ...graphs } = graphCases();
  await assert.rejects(generatePptx({ title: 'Service desk pilot', slides: [owners] }), /Missing branches/);
  console.log('Rejected incomplete approval workflow');
  for (const [id, slide] of Object.entries(graphs)) cases[id] = [slide];
  for (const [id, slides] of Object.entries(cases)) {
    const base = path.join(root, id);
    const { review, buffer } = await generatePptx({
      title: 'Service desk pilot',
      slides,
      accentColor: '075662',
      convert: async (b) => {
        fs.writeFileSync(base + '.pptx', b);
        execFileSync(
          'libreoffice',
          [
            '-env:UserInstallation=' + pathToFileURL(path.join(root, 'profile')).href,
            '--headless',
            '--convert-to',
            'pdf',
            '--outdir',
            root,
            base + '.pptx',
          ],
          { timeout: 60000 },
        );
        return fs.readFileSync(base + '.pdf');
      },
    });
    fs.writeFileSync(base + '.pptx', buffer);
    console.log(id, review.verified, review.pages, review.issues);
    assert.equal(review.passed, true, JSON.stringify(review.issues));
    assert.equal(review.verified, 'render');
    assert.equal(review.pages, ['road6', 'vertical6', 'flow6', 'sample'].includes(id) ? 2 : 1);
    results[id] = { slides, review };
  }
  fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify(results, null, 2));
  execFileSync(
    process.env.UNO_PYTHON || '/usr/bin/python3',
    [path.join(__dirname, 'test-editable-diagrams.py'), root],
    { stdio: 'inherit', timeout: 90000 },
  );
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
