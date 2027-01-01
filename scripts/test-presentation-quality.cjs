// Run with node -r tsx/cjs scripts/test-presentation-quality.cjs.
// Deterministic replay of the public monthly evidence and the original slide 5,
// independently of chat, credentials or network access.
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { produce } = require('../src/lib/pptxgen/produce');
const { layouts } = require('../src/lib/pptxgen/layouts');
const { extractPdfPages } = require('../src/lib/artifact-preview/validation');
const { critique } = require('../src/lib/pptxgen/critic');
const { openPackage } = require('../src/lib/projects/office');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'presentation-quality-'));
console.log(root);
const data = [
  [914612, 992352, 868259],
  [928250, 975109, 881936],
];
const totals = data.map((a) => a.reduce((x, y) => x + y));
const sources = ['25010', '25016', '25019']
  .map((v) => 'https://www.nps.gov/yell/learn/news/' + v + '.htm')
  .join('\n');
const lanes = ['Guest', 'Dispatch', 'Driver'];
const comparison = {
  type: 'comparison',
  title: 'Facts Measured, Assumptions Labeled',
  description: 'Left is published NPS data. Right is our proposal, none of it observed yet.',
  leftContent:
    'Measured - NPS releases\nJune-August 2025: 2,785,295 visits\nChange vs 2024: +0.4%\nJuly is the busiest month in both years\nCounts are visits, not unique people',
  rightContent:
    'Proposed - lodge, unverified\nOne 12-seat vehicle, one loop, six days a week\nGo threshold: 120 riders per operating day\nSeason 12 June to 30 Sept 2027\nRidership, approvals and revenue: none observed',
  evidence: sources,
};
const chart = {
  type: 'chart',
  title: 'July visits fell while June and August grew',
  description: 'Yellowstone recreation visits by month, 2024 and 2025',
  chartData: {
    chartType: 'bar',
    categories: ['June', 'July', 'August'],
    series: data.map((values, i) => ({ name: String(2024 + i), values })),
    showLegend: true,
    showValues: true,
    yAxisLabel: 'Recreation visits',
  },
  evidence: sources,
  speakerNotes:
    'The monthly counts come directly from the NPS releases. Changes compare the same month year over year.',
};
const slide = (type, extra) => ({
  type,
  title: 'How the team will assess demand and decide whether to proceed',
  ...extra,
});
const agenda = slide('agenda', {
  title: 'The board needs a demand test before a launch',
  agendaData: {
    items: [
      { title: 'How much did park traffic change?' },
      { title: 'What can the lodge measure directly?' },
      { title: 'Can the proposed timetable work?' },
      { title: 'When should the board vote?' },
    ],
  },
  speakerNotes: 'See slide 7 for seat requests and slides 9 to 11 for the board decision.',
  jump: { label: 'See guest requests', slide: 7 },
});
const lane = slide('swimlane', {
  title: 'A full shuttle sends the guest back to choose a time',
  swimlaneData: {
    lanes,
    steps: ['Request seat', 'Seat available?', 'Pickup', 'Confirm boarding'].map((title, i) => ({
      number: i + 1,
      title,
      lane: lanes[i % 3],
      kind: i === 1 ? 'decision' : 'task',
    })),
    edges: [
      { from: 1, to: 2, label: 'Request' },
      { from: 2, to: 1, label: 'Full: retry' },
      { from: 2, to: 3, label: 'Available' },
      { from: 3, to: 4, label: 'Boarded' },
    ],
  },
  jump: { label: 'Back to overview', slide: 2 },
});
const parallel = slide('process', {
  title: 'Both checks must pass before launch review',
  processData: {
    steps: ['Plan service', 'Vehicle check', 'Staffing check', 'Launch review'].map((title, i) => ({
      title,
      number: i + 1,
      kind: ['fork', 'task', 'task', 'join'][i],
    })),
    edges: [
      [1, 2],
      [1, 3],
      [2, 4],
      [3, 4],
    ].map(([from, to]) => ({ from, to })),
  },
  jump: { label: 'Back to overview', slide: 2 },
});
const timeline = slide('timeline', {
  title: 'The board can stop before committing funds',
  description: 'Proposed milestones for 2027. Each operational step depends on board approval.',
  timelineData: {
    events: [
      ['Jan', 'Test demand', 'Guest Services collects guest interest.'],
      ['Feb', 'Obtain quotes', 'Operations checks staffing and vehicle costs.'],
      ['Apr', 'Decide on launch', 'The board reviews the cost ceiling and schedule.'],
      ['Jun', 'Start if approved', 'Dispatch records boardings by departure.'],
      ['Aug', 'Review results', 'Compare bookings with available seats.'],
      ['Oct', 'Vote on renewal', 'The board reviews utilization and cost.'],
    ].map(([month, title, description]) => ({ date: month + ' 2027', title, description })),
  },
});
const grid = slide('icon-grid', {
  title: 'Park visits cannot predict shuttle bookings',
  iconGridData: {
    items: [
      ['Visit counts', 'Counts include repeat visits.'],
      ['Vehicle capacity', 'The lodge needs a timed route.'],
      ['Pickup location', 'The lodge needs corridor data.'],
      ['Guest intent', 'Test willingness to book a seat.'],
    ].map(([title, desc]) => ({ title, desc, icon: 'idea' })),
  },
});
const title = slide('title', {
  title: 'Yellowstone shuttle trial',
  description:
    'Test guest demand before authorizing service for summer 2027. Park visits grew just 0.36% across the three summer months.',
});
const stats = slide('stats', {
  title: 'Summer visits grew by only 10,072',
  description: 'June through August at Yellowstone National Park',
  stats: [
    { label: '2024 visits', value: '2,775,223' },
    { label: '2025 visits', value: '2,785,295' },
    { label: 'Year-over-year increase', value: '0.36%' },
  ],
  claims: [
    ...totals.map((value, i) => ({
      label: 'Recreation visits',
      period: 'June–August ' + (2024 + i),
      unit: 'visits',
      value,
      operation: 'sum',
      inputs: data[i],
      status: 'calculated',
    })),
    {
      label: 'Change',
      period: '2024 to 2025',
      unit: '%',
      status: 'calculated',
      value: 0.36,
      decimals: 2,
      operation: 'percentChange',
      inputs: totals,
    },
  ],
  evidence: sources,
});
const closing = slide('closing', {
  title: 'Authorize a demand test and quotes only',
  content:
    'Guest Services will collect reservations and route quotes.\nThe board will decide on service in April 2027.\nNo operating expenditure is authorized.',
});
const yellowstone = {
  title: 'Yellowstone lodge board',
  accentColor: '2F6B45',
  brief: { audience: 'Lodge board', purpose: 'pitch', decision: 'Authorize research only' },
  decisionData: {
    owner: 'Guest Services',
    approver: 'board',
    action: 'collect reservations and route quotes',
    fundingRequested: false,
    capacity: {
      unit: 'boardings',
      unitsPerRun: 12,
      targetPerDay: 120,
      loadPercent: 60,
      runsPerDay: 17,
      minutesPerRun: 25,
      minutesPerDay: 480,
    },
  },
  slides: [
    title,
    agenda,
    stats,
    chart,
    comparison,
    grid,
    lane,
    parallel,
    timeline,
    slide('stats', {
      title: 'Test whether a single vehicle can make 17 runs',
      description: 'Illustrative assumptions for a capacity test. Operations must time the route.',
      stats: [
        { label: 'Runs per day', value: '17', caption: '25 minutes per run within 8 hours' },
        { label: 'Minimum boardings', value: '123', caption: '60% of 204 seats, rounded up' },
        { label: 'Proposed target', value: '120', caption: 'The occupancy test is stricter.' },
      ],
      evidence:
        'Illustrative scenario. Assume one boarding per occupied seat per run. 17 × 25 = 425 minutes before breaks. Do not launch until quotes, staffing and route tests support a budget cap.',
    }),
    closing,
  ],
};
const all = [
  title,
  agenda,
  stats,
  chart,
  comparison,
  lane,
  parallel,
  grid,
  { ...timeline, timelineData: { events: timeline.timelineData.events.slice(0, 3) } },
  closing,
  slide('content', { content: 'Ask guests about travel preferences.' }),
  slide('two-column', { leftContent: 'Earlier departures', rightContent: 'Later departures' }),
  slide('table', { evidence: 'Synthetic data for layout QA in test-presentation-quality.cjs', tableData: { headers: ['Team', 'Task'], rows: [['Desk', 'Book']] } }),
  slide('metric-cards', { metricCardsData: { cards: [{ label: 'Responses', value: '125', trend: 'up' }] } }),
  slide('swot', {
    swotData: {
      strengths: ['Staff'],
      weaknesses: ['Capacity'],
      opportunities: ['New stops'],
      threats: ['Delays'],
    },
  }),
  slide('funnel', {
    funnelData: {
      stages: [
        { label: 'Requests', value: 100 },
        { label: 'Booked', value: 45 },
      ],
      showPercentages: true,
    },
  }),
  slide('before-after', {
    beforeAfterData: {
      left: { label: 'Before', content: 'Phone' },
      right: { label: 'After', content: 'Online' },
    },
  }),
  slide('kanban', {
    kanbanData: {
      columns: [
        { header: 'Open', cards: ['Check schedule'] },
        { header: 'Done', cards: ['Count seats'] },
      ],
    },
  }),
  slide('pyramid', {
    pyramidData: { levels: [{ label: 'Service' }, { label: 'Demand', description: 'Guest survey' }] },
  }),
  slide('radial-progress', { radialProgressData: { items: [{ label: 'Progress', value: 20 }] } }),
  slide('comparison-matrix', { evidence: 'Synthetic data for layout QA in test-presentation-quality.cjs',
    comparisonMatrixData: { headers: ['Check', 'A', 'B'], rows: [{ criteria: 'Seats', A: '12', B: '18' }] },
  }),
  slide('quote', {
    quoteData: { quote: 'Can a shuttle meet the needs of our guests?', attribution: 'Workshop question' },
  }),
  slide('team', { teamData: { members: [{ name: 'Alex', role: 'Operations', bio: 'Fleet checks' }] } }),
  slide('geo', { geoData: { markers: [{ label: 'Yellowstone', lat: 44.6, lng: -110.5 }] } }),
  slide('image', { layout: 'split-left', description: 'Illustration for layout testing.' }),
];
const get = (d, t) => Array.from(d.getElementsByTagName(t));
async function render(name, b) {
  const ppt = path.join(root, name + '.pptx');
  fs.writeFileSync(ppt, b);
  execFileSync(
    'libreoffice',
    [
      '-env:UserInstallation=' + pathToFileURL(path.join(root, 'profile')).href,
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      root,
      ppt,
    ],
    { timeout: 90000 },
  );
  return fs.readFileSync(path.join(root, name + '.pdf'));
}
async function run(story, name) {
  const convert = (b) => render(name, b);
  let calls = 0;
  const out = await produce(story, {
    convert,
    image: async () => {
      calls++;
      return require('sharp')(Buffer.from(require('../src/lib/pptxgen/icons').icons.transport))
        .png()
        .toBuffer();
    },
  });
  console.log(name, out.review.verified, out.review.pages, out.review.issues, out.review.warnings.length);
  fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(out.review, null, 2));
  assert.equal(out.review.verified, 'render');
  assert.ok(calls <= 1);
  fs.writeFileSync(path.join(root, name + '.pptx'), out.buffer);
  fs.writeFileSync(path.join(root, name + '.pdf'), out.pdf);
  return out;
}
async function main() {
  await run(
    { title: 'Full image', slides: [{ title: 'Image sample', type: 'image', layout: 'full' }] },
    'image',
  );
  const y = await run(yellowstone, 'Yellowstone');
  const multiline = await run(
    {
      title: 'Workshop',
      font: 'Missing test face',
      theme: 'dark',
      slides: [
        {
          type: 'comparison',
          title: 'Workshop priorities\nProposed milestones\nVoting procedure',
          description: 'Options for a volunteer committee',
          leftContent: 'Keep\nTraining',
          rightContent: 'Change\nSchedule',
        },
      ],
    },
    'multiline',
  );
  assert.equal(multiline.review.pages, 1);
  assert.equal(y.review.pages, 12);
  assert.match(y.plan.pages[1].speakerNotes, /slides 9 to 12/);
  assert.equal(new Set(y.plan.pages[5].iconGridData.items.map((i) => i.icon)).size, 4);
  assert.equal(y.plan.pages[4].title, comparison.title);
  assert.deepEqual(new Set(all.map((x) => x.type)), new Set(layouts));
  const output = await run(
    { title: 'Layout QA', slides: all, decisionData: yellowstone.decisionData },
    'layouts',
  );
  const rendered = await extractPdfPages(output.pdf, true);
  const z = openPackage(output.buffer);
  const spill = openPackage(output.buffer);
  for (const [index, frame] of output.plan.pages.entries()) {
    const key = 'ppt/slides/slide' + (index + 1) + '.xml';
    const xml = new DOMParser().parseFromString(z.readAsText(key), 'application/xml');
    const objects = get(xml, 'p:sp');
    const byName = (name) => objects.find((o) => get(o, 'p:cNvPr')[0].getAttribute('name') === name);
    const header = byName('Headline');
    const offset = get(header, 'a:off')[0],
      size = get(header, 'a:ext')[0];
    // A two-line box may contain just one line of ink. Strike the last
    // rendered title line even when this theme has no decorative rule.
    const { boxes, height } = rendered[index].layout;
    const top = Number(offset.getAttribute('y')) / 12700;
    const bottom = top + Number(size.getAttribute('cy')) / 12700;
    const titleLines = boxes.filter(b => {
      const baseline = height - b.y;
      return b.text.trim() && baseline >= top && baseline <= bottom;
    });
    assert.ok(titleLines.length, 'Missing rendered title on slide ' + (index + 1));
    const line = titleLines.at(-1);
    const strike = Math.round((height - line.y - line.height / 3) * 12700);
    const id = 1 + Math.max(...get(xml, 'p:cNvPr').map((n) => Number(n.getAttribute('id'))));
    const rule = new DOMParser().parseFromString(`
      <p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:nvSpPr><p:cNvPr id="${id}" name="Test strike"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="${offset.getAttribute('x')}" y="${strike}"/>
            <a:ext cx="${size.getAttribute('cx')}" cy="12700"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="BB0000"/></a:solidFill><a:ln><a:noFill/></a:ln>
        </p:spPr>
      </p:sp>`, 'application/xml');
    get(xml, 'p:spTree')[0].appendChild(xml.importNode(rule.documentElement, true));
    z.updateFile(key, Buffer.from(new XMLSerializer().serializeToString(xml)));
    const tight = new DOMParser().parseFromString(spill.readAsText(key), 'application/xml');
    const title = get(tight, 'p:sp').find((o) => get(o, 'p:cNvPr')[0].getAttribute('name') === 'Headline');
    get(title, 'a:ext')[0].setAttribute('cx', '914400');
    spill.updateFile(key, Buffer.from(new XMLSerializer().serializeToString(tight)));
  }
  const corrupted = z.toBuffer();
  const broken = await critique(corrupted, output.plan.pages, await render('broken', corrupted));
  assert.equal(broken.passed, false);
  const detected = output.plan.pages.map((p, i) =>
    broken.issues.some((v) => v.startsWith('Slide ' + (i + 1) + ' · Line or underline')),
  );
  console.log('Underline collisions detected', detected.filter(Boolean).length, 'of', all.length);
  assert.deepEqual(detected.flatMap((ok, i) => ok ? [] : [i + 1]), [], 'Missed collisions');
  const tight = spill.toBuffer();
  const report = await critique(tight, output.plan.pages, await render('spill', tight));
  const spills = output.plan.pages.filter((p, i) =>
    report.issues.some((v) =>
      v.startsWith('Slide ' + (i + 1) + ' · Text extends beyond its shape. Headline'),
    ),
  );
  console.log('Title spillovers detected', spills.length, 'of', all.length);
  assert.equal(spills.length, all.length);
}
module.exports = { yellowstone, render, root };
if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
