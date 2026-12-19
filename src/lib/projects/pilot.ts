import { validateSolution, type Solution, type Metric } from './model';

const domains = [
  'Capital capital rwa tierOne tierTwo deductions buffers fixedLoss',
  'Liquidity liquid assets highQualityAssets outflows inflows reserves',
  'Earnings income averageAssets interestIncome fees expenses taxes',
  'Credit npl loans provisions arrears writeOffs recoveries',
  'Deposits retail wholesale term demand insured uninsured',
  'Exposures connected largest topTen foreign domestic secured',
  'Funding borrowings interbank bonds overnight facilities commitments',
  'Investments securities equities debt sovereign corporate impaired',
  'Collateral residential commercial cash guarantees pledged eligible',
  'Currency usd eur cad gbp openPosition fxLiabilities',
  'Maturity immediate week month quarter annual longer',
  'Operational fraudLoss systemLoss legalLoss processLoss insuranceLoss recoveredLoss',
  'Stress stressedAssets stressedLoss liquidityOutflow defaultLoss marketLoss incomeLoss',
  'Payments localPayments crossBorder cardVolume wireVolume failedVolume pendingVolume',
  'Derivatives notional replacement positiveFair negativeFair swaps forwards',
  'Compliance alerts investigations escalations openCases closedCases highRiskClients',
  'Customers individuals companies trusts partnerships residents nonResidents',
  'Resilience disruptions outages minutesDown incidents testsRun testsFailed',
  'Reporting expected received timely amended rejected disputed',
  'Supervision findings inspections overdue critical openActions verified',
  'Complaints complaints resolved upheld rejectedClaims escalated awaiting',
  'Staffing employees vacancies departures hires contractors trainingHours',
  'Branches branches atms agencies offices closures openings',
  'Governance directors independent meetings auditFindings boardReviews exceptions',
];
function base(seed: number) {
  return {
    seed,
    accent: '#075662',
    audience: 'Executive committee',
    requirements: [
      'Compare entities by quarter and inspect the evidence',
      'Isolate private inputs and keep the prototype offline',
    ],
    decisions: ['Aggregate components before calculating ratios', 'Require explicit review of every change'],
    risks: ['Incomplete records can distort rankings. Withhold incomplete comparisons.'],
    roadmap: [
      'Validate source dates and ownership',
      'Reconcile observations',
      'Review exceptions and assign follow-up',
    ],
    components: [
      { id: 'source', name: 'Source records', boundary: 'Contributor' },
      { id: 'analyst', name: 'Manual review', boundary: 'Internal' },
      { id: 'store', name: 'Versioned catalogue', boundary: 'Private project' },
      { id: 'app', name: 'Decision dashboard', boundary: 'Synthetic only' },
    ],
    flows: [
      { from: 'source', to: 'analyst', interface: 'Spreadsheet', state: 'current' as const },
      { from: 'source', to: 'store', interface: 'Validated workbook', state: 'target' as const },
      { from: 'store', to: 'app', interface: 'Approved snapshot', state: 'target' as const },
    ],
    sources: [
      {
        id: 'demo',
        origin: 'Pilot assumptions and generated observations',
        owner: 'Project owner',
        frequency: 'Quarterly',
        classification: 'Synthetic',
        asOf: '2026-09-30',
        applicability: 'Demonstration only',
        status: 'No regulatory or operational authority',
      },
    ],
    periods: ['Q4 2024', 'Q1 2025', 'Q2 2025', 'Q3 2025', 'Q4 2025', 'Q1 2026', 'Q2 2026', 'Q3 2026'],
  };
}
function random(seed: number) {
  let n = seed;
  return () => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return n / 4294967296;
  };
}
const title = (x: string) => x.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
function dataModel(lines: string[], bank: boolean) {
  const datasets: Solution['datasets'] = [],
    fields: Solution['fields'] = [];
  lines.forEach((line, i) => {
    const [id, ...cols] = line.split(' ');
    datasets.push({
      id,
      name: title(id),
      source: bank && i === 0 ? 'car' : bank && i < 4 ? 'ers' : 'demo',
      grain: 'One entity per quarter',
      keys: ['entity', 'period'],
      related: i ? [datasets[0].id] : [],
      refresh: 'Quarterly',
    });
    if (bank) cols.push(id + 'Records');
    for (const key of cols)
      fields.push({
        id: key,
        dataset: id,
        name: title(key),
        unit: bank && i < 15 && !key.endsWith('Records') ? 'B$m' : 'count',
        mapping: id + '.' + key,
        validation: 'Finite observation per entity and period',
      });
  });
  return { datasets, fields };
}

export function pilot(seed = 2026): Solution {
  const common = base(seed),
    rand = random(seed);
  const { datasets, fields } = dataModel(domains, true);
  const entities = ['Bank A', 'Bank B'];
  const rows = common.periods.flatMap((period, i) =>
    entities.map((entity, b) => {
      const jitter = () => Number((rand() * 0.4).toFixed(2));
      const values = {
        capital: b ? [107, 106, 105, 104, 103, 101, 98, 95][i] : [23, 22, 21, 20, 19, 18, 17.6, 15][i],
        rwa: b ? 300 : 100,
        fixedLoss: b ? 4 : 3,
        liquid: (b ? [144, 141, 140, 136, 137, 135, 133, 132] : [39, 38, 36, 35, 34, 33, 32, 30])[i],
        assets: b ? 300 : 100,
        income: (b ? 12.6 : 1.4) + (i < 7 ? jitter() : 0),
        averageAssets: b ? 300 : 100,
        npl: (b ? 16 : 8) - (7 - i) * 0.5,
        loans: b ? 400 : 100,
        alerts: Math.floor(rand() * 12) + 4,
        incidents: Math.floor(rand() * 5),
        minutesDown: Math.floor(rand() * 75),
      };
      return {
        entity,
        period,
        values,
        evidence: 'FR-' + (b ? 'B' : 'A') + '-' + period.replace(' ', '') + '-v1',
      };
    }),
  );
  const metrics: Metric[] = [];
  function add(
    id: string,
    name: string,
    op: Metric['op'],
    inputs: string[],
    unit: string,
    view: string,
    threshold?: number,
  ) {
    metrics.push({
      id,
      name,
      op,
      fields: inputs,
      unit,
      view,
      threshold,
      owner: view + ' lead',
      decision: 'Review ' + name.toLowerCase() + ' exceptions',
      action: view === 'Capital' ? 'Request a restoration plan' : 'Validate the return and assign a review',
    });
  }
  add('K021', 'Capital adequacy', 'ratio', ['capital', 'rwa'], '%', 'Capital', 17);
  add('K032', 'Liquid assets ratio', 'ratio', ['liquid', 'assets'], '%', 'Liquidity');
  add('K052', 'NPL ratio', 'ratio', ['npl', 'loans'], '%', 'Credit');
  add('K033', 'Return on assets', 'ratio', ['income', 'averageAssets'], '%', 'Earnings');
  add('K024', 'Capital shortfall', 'gap', ['capital', 'rwa'], 'B$m', 'Capital', 17);
  add('K094', 'On-time filings', 'timely', [], '%', 'Reporting');
  add('K097', 'Receipt coverage', 'received', [], '%', 'Reporting');
  add('K119', 'Critical overdue actions', 'overdue', [], 'count', 'Actions');
  add('K120', 'Oldest open action', 'age', [], 'days', 'Actions');
  add('K121', 'Overdue AML reviews', 'reviews', [], 'count', 'AML');
  add('K122', 'Disruption minutes', 'sum', ['minutesDown'], 'count', 'Resilience');
  add('K123', 'System incidents', 'sum', ['incidents'], 'count', 'Resilience');
  add('K124', 'Compliance alerts', 'sum', ['alerts'], 'count', 'AML');
  const candidates = fields.filter(
    (f) => !f.id.endsWith('Records') && !metrics.some((m) => m.op === 'sum' && m.fields[0] === f.id),
  );
  for (let i = 1; i <= 129; i++) {
    const id = 'K' + String(i).padStart(3, '0');
    if (metrics.some((m) => m.id === id)) continue;
    const f = candidates.shift()!;
    add(id, 'Total ' + f.name, 'sum', [f.id], f.unit, 'Catalogue');
  }
  const period = 'Q3 2026';
  const filings = entities.flatMap((entity, b) =>
    ['Financial Return', 'Large Exposures', 'Liquidity', 'Credit'].map((name, i) => ({
      entity,
      period,
      name,
      due: '2026-10-21',
      received: !b && i === 1 ? '2026-10-23' : '2026-10-17',
    })),
  );
  const actions = [
    {
      id: 'ACT_A_026',
      entity: 'Bank A',
      kind: 'Capital',
      owner: 'Bank A lead',
      task: 'Review capital restoration plan',
      due: '2026-09-15',
      asOf: '2026-09-30',
      period,
      evidence: 'FR-A-Q32026-v1',
      critical: true,
    },
    ...['Complete enhanced diligence', 'Reconcile monitoring alerts'].map((task, i) => ({
      id: 'AML_B_0' + (i + 1),
      entity: 'Bank B',
      kind: 'AML',
      owner: 'Compliance lead',
      task,
      due: '2026-09-2' + i,
      asOf: '2026-09-30',
      period,
      evidence: 'AML-B-Q3-' + (i + 1),
      critical: false,
    })),
  ];
  const source = (id: string, origin: string, asOf: string, applicability: string) => ({
    id,
    origin,
    asOf,
    applicability,
    owner: 'Central Bank of The Bahamas',
    frequency: 'Check amendments',
    classification: 'Public',
    status: 'Reference only. Confirm licence class, subsequent amendments and reporting calendar before use.',
  });
  return validateSolution({
    ...common,
    name: 'CBOB Compass',
    objective: 'Identify deteriorating banks and prioritize supervisory follow-up.',
    sources: [
      ...common.sources,
      source(
        'car',
        'https://www.centralbankbahamas.com/viewPDF/documents/2022-08-24-14-06-29-Capital-Adequacy-Guidelines-2022.pdf',
        '2022-08-24',
        'Capital definitions for supervised institutions. The demo target is a scenario assumption.',
      ),
      source(
        'ers',
        'https://www.centralbankbahamas.com/bank-supervision/downloadable-forms/excel-reporting-system-ers',
        'Reviewed 2026-12-17',
        'Check the applicable ERS form set for each reporting institution. The older filing instructions and current forms require reconciliation.',
      ),
      source(
        'guidance',
        'https://www.centralbankbahamas.com/viewPDF/documents/2019-06-26-10-35-32-Guidance-Notes-for-the-Completion-of-the-Financial-Return.pdf#page=5',
        'Archive 2019-06-26',
        'Historical quarterly filing guidance for public licensees. The four demo returns and dates are synthetic.',
      ),
    ],
    entities,
    rows,
    datasets,
    fields,
    metrics,
    filings,
    actions,
    tests: [
      ['K021', 27.5],
      ['K032', 40.5],
      ['K033', 3.5],
      ['K052', 4.8],
      ['K024', 2],
      ['K094', 87.5],
      ['K097', 100],
      ['K119', 1],
      ['K120', 15],
      ['K121', 2],
      ['K001',110], ['K002',400], ['K007',7], ['K008',162], ['K009',400],
      ['K014',14], ['K015',400], ['K020',24], ['K022',500],
      ...(['minutesDown','incidents','alerts'] as const).map((field,index)=>[
        'K12'+(index+2),rows.filter(r=>r.period===period).reduce((sum,r)=>sum+r.values[field],0)
      ]),
    ]
      .map(([metric, expected]) => ({ metric, expected, entity: 'Sector', period }))
      .concat([{ metric: 'K021', expected: 28.9, entity: 'Sector', period: 'Q2 2026' }]),
  });
}
export function operations(seed = 2026): Solution {
  const common = base(seed),
    rand = random(seed),
    entities = ['East', 'West'];
  return validateSolution({
    ...common,
    name: 'Dispatch operations',
    objective: 'Find depots that need additional capacity.',
    ...dataModel(['Delivery delivered scheduled'], false),
    entities,
    rows: common.periods.flatMap((period, i) =>
      entities.map((entity, b) => ({
        period,
        entity,
        evidence: entity + ' manifest ' + period,
        values: { delivered: i === 7 ? 90 + b * 6 : 80 + Math.floor(rand() * 19), scheduled: 100 },
      })),
    ),
    metrics: [
      {
        id: 'D01',
        name: 'Delivery rate',
        op: 'ratio',
        fields: ['delivered', 'scheduled'],
        unit: '%',
        view: 'Service',
        decision: 'Assign drivers',
        owner: 'Dispatcher',
        action: 'Rebalance routes',
        threshold: 95,
      },
    ],
    actions: [],
    filings: [],
    tests: [{ metric: 'D01', expected: 93, period: 'Q3 2026', entity: 'Sector' }],
  });
}
