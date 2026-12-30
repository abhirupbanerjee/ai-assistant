// Fictional layout specimens for tests and design review only. No sample data,
// instructions, URLs or example claims belong in the model's evidence packet.
import type { LayoutId } from '../../src/lib/pptxgen/layout-guidance';
import type { SlideDefinition } from '../../src/types/pptx-gen';

export const layoutSlides: Record<LayoutId, SlideDefinition> = {
  journey: {
    title: 'How applicants check an order',
    type: 'process',
    description: 'Applicants who cannot confirm access can still ask the service desk for help.',
    processData: {
      showNumbers: false,
      steps: [
        { number: 1, title: 'Find order' },
        { number: 2, title: 'Sign in' },
        { number: 3, title: 'Access verified?', kind: 'decision' },
        { number: 4, title: 'Read status' },
        { number: 5, title: 'Get help' },
      ],
      edges: [
        { from: 1, to: 2 },
        { from: 2, to: 3 },
        { from: 3, to: 4, label: 'Yes' },
        { from: 3, to: 5, label: 'No' },
      ],
    },
  },
  owners: {
    title: 'Who handles a permit correction?',
    type: 'swimlane',
    description:
      'The reviewer sends incomplete forms back to the applicant. The permit office issues the permit.',
    swimlaneData: {
      lanes: ['Applicant', 'Reviewer', 'Permit office'],
      showNumbers: false,
      steps: [
        { number: 1, title: 'Send form', lane: 'Applicant' },
        { number: 2, title: 'Complete?', lane: 'Reviewer', kind: 'decision' },
        { number: 3, title: 'Issue permit', lane: 'Permit office' },
        { number: 4, title: 'Receive permit', lane: 'Applicant' },
      ],
      edges: [
        { from: 1, to: 2 },
        { from: 2, to: 1, label: 'Revise' },
        { from: 2, to: 3, label: 'Yes' },
        { from: 3, to: 4 },
      ],
    },
  },
  systems: {
    title: 'How an order update reaches the applicant',
    type: 'exhibit',
    description: 'The registry sends the update. The portal displays the status and when it last changed.',
    exhibit: {
      version: 1,
      role: 'diagram',
      blocks: [
        {
          kind: 'graph',
          nodes: [
            { id: 'r', label: 'Order registry', icon: 'source' },
            { id: 'e', label: 'Status service' },
            { id: 'p', label: 'Applicant portal' },
          ],
          edges: [
            { from: 'r', to: 'e', label: 'Order event' },
            { from: 'e', to: 'p', label: 'Status and time' },
          ],
        },
      ],
    },
  },
  exchange: {
    title: 'How the portal retrieves a status',
    type: 'mermaid',
    mermaidMode: 'vector',
    mermaid: [
      'sequenceDiagram',
      'participant P as Portal',
      'participant S as Status service',
      'participant R as Registry',
      'P->>S: Request status',
      'S->>R: Look up order',
      'R-->>S: Status and time',
      'S-->>P: Display update',
    ].join('\n'),
  },
  comparison: {
    title: 'Order tracking is ready for a pilot review',
    type: 'exhibit',
    description: 'Illustrative assessment of two proposed services',
    exhibit: {
      version: 1,
      layout: 'columns',
      weights: [2, 1],
      role: 'comparison',
      blocks: [
        {
          kind: 'table',
          headers: ['Requirement', 'Order tracking', 'Online renewal'],
          rows: [
            ['Service owner', 'Confirmed', 'Confirmed'],
            ['Access tests', 'Passed', 'Pending'],
            ['Support route', 'Tested', 'Pending'],
          ],
        },
        {
          kind: 'statement',
          title: 'Review rule',
          text: 'Review a service only after it meets every requirement.',
          detail: 'The renewal team still needs to test access and support.',
        },
      ],
    },
  },
  trend: {
    title: 'Weekly support calls fell by half',
    type: 'chart',
    layout: 'split-left',
    description: 'In this example, calls fell by 16 in each of the final two weeks.',
    content: 'Check order volumes before attributing the decline to the pilot.',
    chartData: {
      chartType: 'bar',
      categories: ['Week 1', 'Week 2', 'Week 3', 'Week 4'],
      series: [{ name: 'Illustrative calls', values: [80, 72, 56, 40] }],
      showValues: true,
      showLegend: false,
      yAxisLabel: 'Calls',
    },
    speakerNotes: 'Illustrative data for a fictional pilot. The decrease is (80 − 40) / 80 = 50%.',
  },
  schedule: {
    title: 'When the team will review pilot results',
    type: 'timeline',
    description: 'Illustrative schedule. The sponsor will decide whether to expand after the review.',
    timelineData: {
      events: [
        { date: 'May 3', title: 'Baseline', description: 'Count support calls before the pilot.' },
        { date: 'May 10', title: 'Access test', description: 'Check who can view an order.' },
        { date: 'May 17', title: 'Pilot starts', description: 'Invite the first group of applicants.' },
        { date: 'June 14', title: 'Review', description: 'Compare call rates and check complaints.' },
      ],
    },
  },
  decision: {
    title: 'Approve a limited test of order tracking',
    type: 'two-column',
    leftContent:
      'What the sponsor can approve\nThe service team can test read-only access with volunteers.\n\nThe pilot lead will report failed checks and support requests.',
    rightContent:
      'What still needs approval\nThe registry must confirm access rules before a public launch.\n\nThe sponsor will decide whether to expand after reviewing the results.',
  },
  visual: {
    title: 'What applicants see after signing in',
    type: 'exhibit',
    description: 'Illustrative screen for a proposed tracking service',
    exhibit: {
      version: 1,
      layout: 'columns',
      weights: [1, 1],
      blocks: [
        {
          kind: 'phone',
          title: 'Order tracking',
          items: [
            { label: 'Status', detail: 'Ready to collect' },
            { label: 'Collection point', detail: 'Central office' },
            { label: 'Next step', detail: 'Choose a time' },
          ],
        },
        {
          kind: 'statement',
          title: 'Collection',
          text: 'Choose a collection time before travelling.',
          detail: 'If no time works, contact the service desk.',
        },
      ],
    },
  },
  lessons: {
    title: 'What two service desks can teach the pilot team',
    type: 'table',
    description: 'Fictional examples. Each proposal needs a local test before adoption.',
    tableData: {
      headers: ['Reference desk', 'Observed practice', 'Proposed local test'],
      columnWidths: [1, 2, 2],
      rows: [
        [
          'North office',
          'Staff offer a callback after a failed lookup.',
          'Check whether applicants can request help without starting over.',
        ],
        [
          'East office',
          'Staff reserve a collection time when the order is ready.',
          'Test appointment changes with applicants who need phone support.',
        ],
      ],
    },
  },
  readiness: {
    title: 'The team needs to test portal access to the register',
    type: 'two-column',
    leftContent:
      'What the team confirmed\nThe register records each status change and its time.\n\nStaff can find an order by its reference number.',
    rightContent:
      'What the team needs to verify\nCan the portal show only the applicant’s own order?\n\nHow quickly does an update reach the portal?',
  },
  assurance: {
    title: 'The pilot needs evidence for each release check',
    type: 'table',
    description: 'Proposed responsibilities for the fictional pilot. All three checks remain open.',
    tableData: {
      headers: ['Release check', 'Evidence needed', 'Responsible owner'],
      columnWidths: [3, 5, 3],
      rows: [
        ['Access', 'A test confirms an applicant cannot read someone else’s order.', 'Registry lead'],
        [
          'Service interruption',
          'A rehearsal shows staff can recover the last saved order.',
          'Operations lead',
        ],
        ['Assisted service', 'An applicant completes the task by phone during a test.', 'Service desk lead'],
      ],
    },
  },
  measures: {
    title: 'How the team will measure the pilot',
    type: 'table',
    description: 'Illustrative plan. The team will measure a baseline before setting targets.',
    tableData: {
      headers: ['Outcome', 'Proposed measure', 'Data source'],
      columnWidths: [3, 5, 3],
      rows: [
        [
          'Successful lookups',
          'Completed lookups divided by all attempts in the same week',
          'Portal event log',
        ],
        [
          'Timely updates',
          'Median time from a recorded change to its display in minutes',
          'Registry and portal logs',
        ],
        ['Less effort', 'Repeat calls per order in the same month', 'Service desk records'],
      ],
    },
  },
};
