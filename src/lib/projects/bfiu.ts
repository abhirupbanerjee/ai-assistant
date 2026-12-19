import { validateSolution } from './model';

// Fictional aggregates for the review workflow. These dates and targets have no legal authority.
export function bfiu() {
  const entities = ['Banks', 'Insurers', 'Gaming'];
  const periods = ['Q2 2026', 'Q3 2026'];
  const counts = [
    [10, 10, 10],
    [6, 5, 6],
    [4, 3, 4],
    [10, 9, 10],
    [6, 5, 5],
    [4, 2, 3],
  ];
  const tests = [
    [90, 100, 83.3333, 75],
    [100, 100, 100, 100],
    [80, 90, 83.3333, 50],
    [90, 100, 83.3333, 75],
  ].flatMap((values, i) =>
    values.map((expected, j) => ({
      metric: i % 2 ? 'K06' : 'K05',
      entity: ['Sector', ...entities][j],
      period: periods[Math.floor(i / 2)],
      expected,
    })),
  );
  const planned = [
    ['K01', 'STR intake', 'A01 Intake'],
    ['K02', 'Immediate disclosures', 'A01 Intake'],
    ['K03', 'Open information requests', 'A01 Intake'],
    ['K04', 'Handling exceptions', 'A02 Coverage'],
    ['K07', 'Completed analyses', 'A03 Analysis'],
    ['K08', 'Outbound exchanges', 'A03 Analysis'],
    ['K09', 'Governance milestones', 'A04 Governance'],
  ];
  return validateSolution({
    name: 'BFIU Intelligence',
    audience: 'A05 Executive review',
    objective: 'Assess quarterly coverage using synthetic sector totals.',
    seed: 2026,
    accent: '#075662',
    requirements: [
      'Count distinct expected obligations including nil returns.',
      'Separate timely, late and missing returns.',
      'Suspend window scoring without a confirmed cutoff.',
    ],
    decisions: [
      'Use first valid receipt for timeliness.',
      'Use any valid receipt by snapshot for coverage.',
      'Only K05 has a pilot threshold.',
    ],
    risks: [
      'G01 · Confirm STR particulars, auditor and insurer scope, urgent follow-up and confidentiality.',
      'G02 · Confirm immediate disclosure, quarterly and nil reporting and the current portal calendar. The sample close is illustrative.',
      'G03 · Confirm production, freeze, privilege, retention and dissemination rules.',
      'G04 · Verify annual report, estimates, accounts and parliamentary steps separately.',
      'Aggregates cannot verify duplicate receipts or first-valid receipt timing.',
    ],
    roadmap: [
      'Confirm source versions and reporting calendar.',
      'Reconcile the obligation register and evidence.',
      'Review exceptions quarterly with A05.',
    ],
    sources: [
      {
        id: 'R03',
        origin: 'Synthetic quarterly returns',
        owner: 'A02 Coverage',
        frequency: 'Quarterly',
        classification: 'Synthetic',
        asOf: '2026-10-20',
        applicability: 'Demonstration only',
        status: 'TEST · legal calendar unresolved',
      },
    ],
    components: [
      { id: 'register', name: 'R03 register', boundary: 'Restricted intake' },
      { id: 'data', name: 'D03 aggregate', boundary: 'Private project' },
      { id: 'views', name: 'Review dashboard', boundary: 'Approved totals' },
    ],
    flows: [
      { from: 'register', to: 'data', interface: 'Validated quarterly workbook', state: 'target' },
      { from: 'data', to: 'views', interface: 'Approved snapshot', state: 'current' },
    ],
    datasets: [
      {
        id: 'D03',
        name: 'Quarterly coverage',
        source: 'R03',
        grain: 'Sector per quarter',
        keys: ['entity', 'period'],
        related: [],
        refresh: 'Quarterly',
      },
    ],
    fields: ['expected', 'timely', 'received'].map((id, i) => ({
      id,
      name: ['Expected incl. nil', 'By close', 'By snapshot'][i],
      dataset: 'D03',
      unit: 'count',
      mapping: 'D03.' + id,
      validation: 'Distinct obligations including nil',
    })),
    metrics: ['timely', 'received'].map((field, i) => ({
      id: i ? 'K06' : 'K05',
      name: i ? 'Receipt coverage' : 'Timely coverage',
      fields: [field, 'expected'],
      op: 'ratio',
      unit: '%',
      threshold: i ? undefined : 90,
      owner: 'A02 Coverage',
      view: 'Reporting',
      decision: i ? 'Trace missing returns at snapshot' : 'First valid by confirmed close. Flag below 90%.',
      action: 'Verify exceptions and record disposition.',
    })),
    plannedMetrics: planned.map(([id, name, owner]) => ({ id, name, owner })),
    batches: periods.map((period, i) => ({
      period,
      zone: 'America/Nassau',
      observed: i ? '2026-10-20T16:00:00-04:00' : '2026-07-20T16:00:00-04:00',
      cutoff: i ? '2026-10-15T16:00:00-04:00' : '2026-07-15T16:00:00-04:00',
      complete: true,
    })),
    entities,
    periods,
    tests,
    filings: [],
    actions: [],
    rows: counts.map(([expected, timely, received], i) => ({
      entity: entities[i % 3],
      period: periods[Math.floor(i / 3)],
      evidence: 'TEST R03 · D03 row ' + (i + 1),
      values: { expected, timely, received },
    })),
  });
}
