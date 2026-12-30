import type { Frame, Story } from '../pptxgen/storyboard';
import { choose, type Design, type Density, type Family } from './catalog';

export const names: Record<Family, string> = {
  executive: 'Branch service review',
  consulting: 'Permit intake redesign',
  proposal: 'Government permit service proposal',
};
const proposalNotes: Record<string, string> = {
  'proposal-cover':
    'Harbour Works submits this bid for tender MCS-26-014. The Ministry will host the pilot in its existing environment.',
  'executive-summary':
    'The pilot covers market stall renewals at East Wharf. Compare repeat visits in the first month with the prior month before considering a second office.',
  introduction:
    'The Ministry supplies a test registry and assigns a service owner in week 1. Fees remain payable through the existing cashier service. New applications and historic file migration are excluded.',
  'relevant-credentials':
    'Rina led the first two assignments. Kai led the registry work, including tests to prevent duplicate permits after a timeout.',
  'project-team':
    'The three workstream leads report to Rina. She chairs the weekly review and escalates blocked decisions to Ministry sponsor Ada Moss within one working day. Only the Ministry may approve changes to scope or price.',
  'key-personnel-cv':
    'Rina commits 36 of the 120 person-days. She runs the approval meetings and maintains the decision log through handover.',
  'delivery-approach':
    'Nia checks the list of required files with stallholders and officers. Kai demonstrates a complete renewal. Rina records test results and Omar trains the counter team using the same cases.',
  'project-timeline':
    'The week 6 demonstration uses a test registry. Officers then run 20 agreed cases including missing documents, refusals and registry timeouts. The Ministry signs the results in week 10.',
  'solution-design':
    'A resident can replace missing files under the original case ID. Officers record refusals with reasons. Only approvals reach the registry. If a request times out, the case service checks the original ID before retrying.',
  'service-analysis':
    'The East Wharf sample covers 100 delayed renewals from July to September 2026. Officers assigned one main cause per case. These counts do not estimate the delay rate across all renewals.',
  'options-analysis':
    'Use the same checklist and case ID at the counter and online. Record the channel and repeat visits so the Ministry can compare outcomes after launch.',
  'delivery-risks':
    'Red requires immediate sponsor intervention. Amber owners report actions weekly. Green risks remain under observation. Rina checks the register with the Ministry each Friday.',
  'cost-proposal':
    'The fixed price covers 120 person-days at a blended rate of USD 1,000. The Ministry provides hosting and registry access. Future offices and ongoing operations require separate approval.',
  'payment-milestones':
    'Invoice only after the Ministry accepts each deliverable in writing. The week 6 demonstration carries no payment. The three invoices total USD 120,000.',
  'acceptance-criteria':
    'Rina submits the signed test log, source code and handbook to Ada Moss. The Ministry can withhold acceptance while a critical defect remains open and must authorise any wider rollout separately.',
};
const pair = (title: string, leftContent: string, rightContent: string) => ({
  title,
  leftContent,
  rightContent,
});
const table = (title: string, headers: string[], rows: string[][]) => ({
  title,
  tableData: { headers, rows },
});
const stats = (title: string, values: string[][]) => ({
  title,
  stats: values.map(([value, label, caption]) => ({ value, label, caption })),
});
const steps = ['Apply', 'Review', 'Issue'].map((title, i) => ({
  number: i + 1,
  title,
  description: ['Resident submits a form', 'Officer checks the file', 'Registry sends the permit'][i],
}));
// One reusable layout, four worked phases. These are fixtures, never defaults
// for an author's slide or evidence for a customer proposal.
const phases = [
  {
    title: '1. Define the renewal rules',
    context: 'Weeks 1–2   •   Nia Ford, service designer   •   15 person-days across the team',
    objective: 'Give stallholders one list of required documents for both channels.',
    activities:
      'Observe counter renewals. Review 54 cases delayed by missing files. Test the list with stallholders.',
    deliverables: 'A checklist for applicants, a map of both renewal routes and 20 agreed test cases.',
    outcome: 'Ada Moss approves the pilot scope and checklist in week 2 so the team can start the build.',
    example: 'An applicant without proof of tenancy sees which document to bring before visiting East Wharf.',
    notes:
      'Officers assigned a primary cause to each of 100 delayed renewals. Missing files accounted for 54 of them. Nia checks the list against these records and the Ministry’s rules before asking Ada to sign it.',
  },
  {
    title: '2. Build the renewal service',
    context: 'Weeks 3–6   •   Kai Bell, solution architect   •   65 person-days across the team',
    objective: 'Keep each renewal under one case ID from submission to decision.',
    activities:
      'Connect the form to the test registry. Return incomplete cases. Check for an existing ID before retrying.',
    deliverables: 'A working form, an officer review screen and a test registry link with a decision log.',
    outcome: 'At week 6, an officer resumes and approves a case. The test registry returns one permit ID.',
    example: 'After a timeout, look up the case ID. Retry only if the registry confirms no permit exists.',
    notes:
      'Kai demonstrates a stallholder adding a missing file under the original ID. The Ministry checks the case history and verifies that a refusal creates no permit. This demonstration does not trigger an invoice.',
  },
  {
    title: '3. Test renewals with Ministry officers',
    context: 'Weeks 7–10   •   Rina Cole, delivery lead   •   25 person-days across the team',
    objective: 'Verify that only approved renewals create a permit in the registry.',
    activities:
      'Run the 20 agreed cases. Match decisions to registry IDs. Fix defects and repeat failed cases.',
    deliverables:
      'A test log with expected and actual results, a defect register and evidence from each retest.',
    outcome: 'Ada signs the test log in week 10 when all 20 cases pass and no critical defect remains open.',
    example:
      'For a refused renewal, the officer records the reason and checks that the registry issued no permit.',
    notes:
      'Rina compares the case log with the test registry. A retry must return the same permit ID. If a critical defect remains open, she records the owner and retest date and defers acceptance.',
  },
  {
    title: '4. Hand over to the Ministry',
    context: 'Weeks 11–12   •   Omar Ross, training lead   •   15 person-days across the team',
    objective: 'Prepare eight officers to run the service without supplier support.',
    activities:
      'Coach officers on missing files and refusals. Observe each renewal. Rehearse how to report a fault.',
    deliverables: 'An officer handbook, eight training records, the source code and a signed test log.',
    outcome: 'All eight officers complete a supervised renewal each. Ada accepts the handover in week 12.',
    example:
      'An officer helps a stallholder add a missing file at the counter without opening a second case.',
    notes:
      'Omar records each demonstration against the checklist. Rina transfers the code and test log to Ada. The Ministry compares repeat visits with the prior month before deciding whether to add another office.',
  },
];
function phaseExample(index: number, level: Density): Partial<Frame> {
  const p = phases[index];
  const brief = level === 'short';
  return {
    title: p.title,
    description: p.context,
    iconGridData: {
      items: [
        { icon: 'view', title: 'Objective', desc: p.objective },
        {
          icon: 'process',
          title: 'Activities',
          desc: brief ? p.activities.split('. ')[0] + '.' : p.activities,
        },
        { icon: 'source', title: 'Deliverables', desc: p.deliverables },
        { icon: 'verify', title: 'Outcomes', desc: p.outcome },
      ],
    },
    speakerNotes: p.example + ' ' + p.notes,
  };
}
export function referenceLayouts(layouts: Design[]) {
  return layouts.flatMap((d) => (d.id === 'delivery-phase' ? phases.map(() => d) : [d]));
}
export function scheduleExample(horizon: 'pilot' | 'six-month' | 'annual'): Frame {
  const annual = horizon === 'annual',
    pilot = horizon === 'pilot';
  const gantt: NonNullable<Frame['timelineData']>['gantt'] = annual
    ? { unit: 'month', periods: 12, startMonth: 1 }
    : { unit: 'week', periods: pilot ? 12 : 26 };
  const rows: [string, string, 'work' | 'meeting' | 'delivery' | 'milestone', string][] = pilot
    ? [
        ['1. Define', 'Check renewal rules', 'work', '1-2'],
        ['1. Define', 'Scope and checklist', 'delivery', '2'],
        ['1. Define', 'Scope approval', 'milestone', '2'],
        ['2. Build', 'Build the form', 'work', '3-4'],
        ['2. Build', 'Link the registry', 'work', '5-6'],
        ['2. Build', 'Service demo', 'meeting', '6'],
        ['3. Test', 'Run 20 cases and retest', 'work', '7-10'],
        ['3. Test', 'Test report', 'delivery', '10'],
        ['3. Test', 'User acceptance', 'milestone', '10'],
        ['4. Handover', 'Train eight officers', 'work', '11-12'],
        ['4. Handover', 'Code and handbook', 'delivery', '12'],
        ['4. Handover', 'Final acceptance', 'milestone', '12'],
        ['', 'Friday review', 'meeting', '1-12'],
      ]
    : annual
      ? [
          ['1. Define', 'Map permit intake', 'work', '1-2'],
          ['1. Define', 'Intake process map', 'delivery', '2'],
          ['1. Define', 'Scope approval', 'milestone', '2'],
          ['2. Build', 'Build the form', 'work', '3-4'],
          ['2. Build', 'Verify form rules', 'work', '5'],
          ['2. Build', 'Working form', 'delivery', '5'],
          ['3. Pilot', 'Pilot at one office', 'work', '6-8'],
          ['3. Pilot', 'Pilot report', 'delivery', '8'],
          ['3. Pilot', 'Rollout approval', 'milestone', '9'],
          ['4. Rollout', 'Train other offices', 'work', '9-11'],
          ['4. Rollout', 'Monitor the rollout', 'work', '10-12'],
          ['4. Rollout', 'Final acceptance', 'milestone', '12'],
          ['', 'Steering committee', 'meeting', '3,6,9,12'],
        ]
      : [
          ['1. Plan', 'Confirm site needs', 'work', '1-3'],
          ['1. Plan', 'Site plans', 'delivery', '4'],
          ['1. Plan', 'Plan approval', 'milestone', '4'],
          ['2. Build', 'Configure the service', 'work', '5-9'],
          ['2. Build', 'Connect each office', 'work', '10-11'],
          ['2. Build', 'Service demo', 'meeting', '11'],
          ['3. Prepare', 'Test each office', 'work', '12-16'],
          ['3. Prepare', 'Train supervisors', 'work', '17-20'],
          ['3. Prepare', 'Launch approval', 'milestone', '20'],
          ['4. Rollout', 'Office openings', 'milestone', '21,23,25'],
          ['4. Rollout', 'Support new offices', 'work', '21-26'],
          ['4. Rollout', 'Final acceptance', 'milestone', '26'],
          ['', 'Fortnightly review', 'meeting', '2,4,6,8,10,12,14,16,18,20,22,24,26'],
        ];
  return {
    type: 'timeline',
    title: pilot
      ? 'East Wharf delivery by week'
      : annual
        ? 'Annual permit rollout by month'
        : 'Six-month rollout by week',
    timelineData: {
      gantt,
      events: rows.map(([phase, title, kind, date]) => ({ phase: phase || undefined, title, kind, date })),
    },
    speakerNotes:
      (pilot
        ? proposalNotes['project-timeline']
        : annual
          ? 'The steering committee reviews the pilot report in September before training expands to other offices.'
          : 'Supervisors meet every two weeks. The sponsor authorises launch in week 20, followed by one opening every two weeks.') +
      '\nSource: Fictional training scenario. All clients, personnel and figures are illustrative.',
  };
}
function sample(id: string): Partial<Frame> {
  switch (id) {
    case 'board-cover':
      return { title: 'Branch service review', description: 'North Quay Credit Union, September 2026' };
    case 'decision-brief':
      return {
        title: 'A Saturday trial at two branches',
        content:
          'The board can authorise a six-week trial.\nOpen East Bay and Pier Road on Saturdays.\nContinue only if median wait time falls below ten minutes.',
      };
    case 'operating-kpis':
      return stats('September branch visits', [
        ['14 min', 'Median wait', 'Target under 10 min'],
        ['82%', 'Same-day service', 'Target 90%'],
        ['2,410', 'Visits', 'Across both branches'],
      ]);
    case 'launch-roadmap':
      return timeline(
        'Six weeks to test Saturday service',
        ['Staff rota', 'Open both sites', 'Check queues', 'Board review'],
        ['Before launch', 'Week 1', 'Week 3', 'Week 6'],
      );
    case 'meeting-agenda':
      return {
        title: 'Board discussion',
        agendaData: {
          items: ['Service options', 'Staff and funding', 'Decision and review date'].map((title) => ({
            title,
          })),
        },
      };
    case 'strategic-options':
      return pair(
        'How should branches cover weekends?',
        'Rotate existing staff\nMove one team to Saturdays and track weekday queues.',
        'Hire temporary staff\nKeep weekday shifts intact and budget for six extra shifts.',
      );
    case 'policy-change':
      return {
        title: 'Weekend coverage',
        beforeAfterData: {
          left: { label: 'Today', content: 'Both branches close on Saturday. Members return on Monday.' },
          right: { label: 'Proposed trial', content: 'Both branches open from 9 am until noon on Saturday.' },
        },
      };
    case 'service-targets':
      return {
        title: 'Service targets for the trial',
        radialProgressData: {
          items: [
            { label: 'Same-day service', value: 90 },
            { label: 'Calls answered', value: 95 },
            { label: 'Visits by appointment', value: 60 },
          ],
        },
      };
    case 'growth-history':
      return chart(
        'Branch visits rose through September',
        'line',
        ['June', 'July', 'August', 'September'],
        [2060, 2190, 2320, 2410],
        'Visits',
      );
    case 'owner-register':
      return table(
        'Who owns each decision?',
        ['Decision', 'Owner', 'Due'],
        [
          ['Rota', 'Branch manager', 'Before launch'],
          ['Staff cover', 'Operations', 'Each Friday'],
          ['Trial renewal', 'Board', 'Week 6'],
        ],
      );
    case 'customer-voice':
      return {
        title: 'A member’s work schedule',
        quoteData: {
          quote: 'I can visit on Saturday. On weekdays I have to leave work before my shift ends.',
          attribution: 'East Bay member',
          role: 'Illustrative interview',
        },
      };
    case 'leadership-team':
      return {
        title: 'Trial leadership',
        teamData: {
          members: [
            { name: 'Erin Rose', role: 'Branch manager', bio: 'Prepares the weekly rota.' },
            { name: 'Lee Burke', role: 'Operations lead', bio: 'Reviews staffing costs.' },
            { name: 'Dev Poole', role: 'Analyst', bio: 'Compares wait times.' },
          ],
        },
      };
    case 'strategic-priorities':
      return {
        title: 'How the board will assess the trial',
        pyramidData: {
          levels: ['Member access', 'Queue times', 'Staff availability'].map((label) => ({ label })),
        },
      };
    case 'investment-case':
      return {
        title: 'The renewal decision',
        exhibit: {
          version: 1,
          blocks: [
            {
              kind: 'statement',
              text: 'Renew only if median waits fall below ten minutes.',
              detail: 'Compare weekday service before and during the trial.',
            },
            {
              kind: 'list',
              title: 'Evidence for the board',
              items: [
                { label: 'Branch queue logs' },
                { label: 'Weekly staffing costs' },
                { label: 'Member interviews' },
              ],
            },
          ],
        },
      };
    case 'board-actions':
      return {
        title: 'Board decisions before launch',
        content: 'Choose a staffing option.\nName the trial sponsor.\nSet a date for the six-week review.',
      };
    case 'problem-solution':
      return pair(
        'Why do applications stall?',
        'Current problem\nIntake staff discover missing documents after they open a case.',
        'Proposed change\nCheck required documents before the resident submits the form.',
      );
    case 'option-comparison':
      return pair(
        'Two ways to check documents',
        'Manual review\nOfficers handle exceptions well, but each application waits for a reviewer.',
        'Form validation\nThe portal flags missing files immediately. Officers still decide eligibility.',
      );
    case 'intake-process':
      return { title: 'How a permit reaches the resident', processData: { steps } };
    case 'service-architecture':
      return layers('What each service does');
    case 'workshop-cover':
      return { title: 'Permit intake redesign', description: 'Workshop for municipal licensing officers' };
    case 'discovery-findings':
      return {
        title: 'Intake officers identified three delays',
        content:
          'Residents often miss one attachment.\nReviewers retype addresses from the form.\nOfficers answer status questions by phone.',
      };
    case 'current-future':
      return {
        title: 'A single record for each application',
        beforeAfterData: {
          left: {
            label: 'Current practice',
            content: 'A clerk copies emailed details into a tracking sheet.',
          },
          right: { label: 'Proposed practice', content: 'The form opens one case with a reference number.' },
        },
      };
    case 'service-handoffs':
      return {
        title: 'Who handles each step?',
        swimlaneData: {
          lanes: ['Resident', 'Officer'],
          steps: steps.map((s, i) => ({
            ...s,
            lane: i ? 'Officer' : 'Resident',
            description: i === 2 ? 'Officer issues the permit' : s.description,
          })),
        },
      };
    case 'diagnostic-swot':
      return {
        title: 'Readiness for online intake',
        swotData: {
          strengths: ['Experienced officers', 'Existing registry'],
          weaknesses: ['Manual rekeying', 'Duplicate files'],
          opportunities: ['Online status checks', 'Earlier validation'],
          threats: ['Network outages', 'Incomplete records'],
        },
      };
    case 'capability-map':
      return {
        title: 'Services available to residents',
        iconGridData: {
          items: [
            { icon: 'verify', title: 'Check a form', desc: 'Find missing fields.' },
            { icon: 'owner', title: 'Assign a case', desc: 'Identify the officer.' },
            { icon: 'next', title: 'Track progress', desc: 'View the next step.' },
            { icon: 'decision', title: 'Read the decision', desc: 'Download a permit.' },
          ],
        },
      };
    case 'conversion-funnel':
      return {
        title: 'June permit applications',
        funnelData: {
          stages: [
            { label: 'Started', value: 500 },
            { label: 'Submitted', value: 420 },
            { label: 'Complete', value: 360 },
            { label: 'Approved', value: 310 },
          ],
        },
      };
    case 'implementation-waves':
      return scheduleExample('annual');
    case 'vendor-matrix':
      return {
        title: 'Which option meets the requirements?',
        comparisonMatrixData: {
          headers: ['Criterion', 'Existing portal', 'New service'],
          rows: [
            { criteria: 'Offline intake', 'Existing portal': 'Manual', 'New service': 'Included' },
            { criteria: 'Registry link', 'Existing portal': 'Available', 'New service': 'Requires testing' },
            { criteria: 'Staff training', 'Existing portal': 'One day', 'New service': 'Three days' },
          ],
        },
      };
    case 'channel-mix':
      return chart(
        'How residents submitted 420 applications',
        'doughnut',
        ['Online', 'Counter', 'Post'],
        [210, 168, 42],
        'Applications',
      );
    case 'project-commitments':
      return {
        title: 'Actions for the workshop sponsor',
        content:
          'Select the pilot office.\nConfirm the registry test window.\nAssign an owner for staff training.',
      };
    case 'proposal-cover':
      return {
        title: 'Market stall permit renewals',
        description:
          'Technical and financial proposal for the Ministry of Civic Services\nHarbour Works, MCS-26-014, October 2026',
      };
    case 'executive-summary':
      return {
        title: 'Executive summary',
        content:
          'We propose a 12-week pilot at East Wharf.\nStallholders can renew online or in person.\nThe $120,000 fee includes staff training.',
      };
    case 'introduction':
      return pair(
        'Scope of the East Wharf pilot',
        'Ministry requirement\nStallholders need to check which files to bring and track a renewal without a second visit.',
        'Pilot scope\nUse one form for online and counter renewals. Keep fee collection with the cashier and exclude new permits.',
      );
    case 'relevant-credentials':
      return table(
        'Relevant public sector experience',
        ['Client', 'Assignment', 'Result'],
        [
          ['Bay Council, 2024', 'Licence renewals', 'Trained 24 clerks'],
          ['East District, 2025', 'Permit tracking', '18 officers tested at two sites'],
          ['Port Board, 2026', 'Registry integration', 'Reconciled 500 permit IDs'],
        ],
      );
    case 'project-team':
      return {
        title: 'Project team and reporting lines',
        exhibit: {
          version: 1,
          role: 'diagram',
          blocks: [
            {
              kind: 'graph',
              direction: 'down',
              nodes: [
                { id: 'sponsor', label: 'Ada Moss', detail: 'Ministry sponsor' },
                { id: 'lead', label: 'Rina Cole', detail: 'Delivery lead' },
                { id: 'design', label: 'Nia Ford', detail: 'Service designer' },
                { id: 'tech', label: 'Kai Bell', detail: 'Solution architect' },
                { id: 'training', label: 'Omar Ross', detail: 'Training lead' },
              ],
              edges: [
                { from: 'sponsor', to: 'lead' },
                { from: 'lead', to: 'design' },
                { from: 'lead', to: 'tech' },
                { from: 'lead', to: 'training' },
              ],
            },
          ],
          callout: 'Rina reports to Ada each Friday. Ada approves scope changes and accepts deliverables.',
        },
      };
    case 'key-personnel-cv':
      return {
        title: 'Project lead CV',
        content:
          'Rina Cole\nDelivery lead, 8 years in public services\nMSc Information Systems, 2018\n3 days a week for 12 weeks\nEast District, 2025\nLed permit tracking tests with 18 officers at two sites.\nBay Council, 2024\nTrained 24 clerks to process online licence renewals.',
      };
    case 'delivery-approach':
      return {
        title: 'Delivery approach for the 12-week pilot',
        processData: {
          steps: [
            {
              number: 1,
              title: 'Define',
              icon: 'source',
              description: 'Nia Ford tests the checklist with stallholders and officers.',
            },
            {
              number: 2,
              title: 'Build',
              icon: 'data',
              description: 'Kai Bell links both channels to the test registry.',
            },
            {
              number: 3,
              title: 'Test',
              icon: 'verify',
              description: 'Rina Cole verifies 20 cases with Ministry officers.',
            },
            {
              number: 4,
              title: 'Hand over',
              icon: 'owner',
              description: 'Omar Ross trains eight officers and hands over the service.',
            },
          ],
        },
      };
    case 'project-timeline':
      return scheduleExample('pilot');
    case 'solution-design':
      return {
        title: 'How the permit service connects to the registry',
        description: 'Ministry officers decide each case. Only approvals go to the registry.',
        exhibit: {
          version: 1,
          role: 'diagram',
          blocks: [
            {
              kind: 'graph',
              nodes: [
                { id: 'portal', label: 'Resident portal', detail: 'Form and files' },
                { id: 'case', label: 'Case service', detail: 'Assigns a case ID' },
                { id: 'check', label: 'File complete?', role: 'decision' },
                { id: 'review', label: 'Officer console', detail: 'Record decision' },
                { id: 'registry', label: 'Permit registry', detail: 'Issues permit ID' },
              ],
              edges: [
                { from: 'portal', to: 'case' },
                { from: 'case', to: 'check' },
                { from: 'check', to: 'portal', label: 'No, request missing files' },
                { from: 'check', to: 'review', label: 'Yes' },
                { from: 'review', to: 'registry' },
              ],
            },
          ],
          callout: 'The case service stores the permit ID and decision date for the audit log.',
        },
      };
    case 'service-analysis':
      return chart(
        'Missing files delayed 54 of 100 cases',
        'bar',
        ['Missing files', 'Address errors', 'Other'],
        [54, 29, 17],
        'Primary cause for 100 delayed East Wharf renewals, July to September 2026',
      );
    case 'options-analysis':
      return pair(
        'Why retain counter service?',
        'Online only\nStallholders can renew after hours. Anyone without a scanner or phone must find help elsewhere.',
        'Recommended pilot\nCounter staff can scan documents into the same case. Stallholders can then track progress from home.',
      );
    case 'delivery-risks':
      return table(
        'Delivery risks and mitigation',
        ['Risk', 'RAG', 'Mitigation', 'Owner'],
        [
          ['Registry access late', 'Red', 'Escalate to Ada in week 1', 'Kai Bell'],
          ['Missing files', 'Amber', 'Test the checklist with users', 'Nia Ford'],
          ['Staff absences', 'Green', 'Reserve two training dates', 'Omar Ross'],
        ],
      );
    case 'cost-proposal':
      return table(
        'Financial cost proposal in USD',
        ['Work package', 'Person-days', 'Daily rate', 'Fee'],
        [
          ['Discovery', '15', '$1,000', '$15,000'],
          ['Build and integration', '65', '$1,000', '$65,000'],
          ['Testing', '25', '$1,000', '$25,000'],
          ['Training and handover', '15', '$1,000', '$15,000'],
          ['Total', '120', '', '$120,000'],
        ],
      );
    case 'payment-milestones':
      return stats('Payment on acceptance of each milestone', [
        ['$24,000', 'Scope approval', '20% at week 2'],
        ['$60,000', 'User acceptance', '50% at week 10'],
        ['$36,000', 'Handover', '30% at week 12'],
      ]);
    case 'acceptance-criteria':
      return {
        title: 'Conditions for final acceptance',
        content:
          'All 20 cases pass with one permit ID per approval.\nEight officers complete a supervised renewal each.\nThe Ministry accepts the code, handbook and test log.',
      };
    default:
      throw Error('Missing synthetic example');
  }
}
export function scheduleSpecimen(layouts: Design[]): Story {
  const slides = (['pilot', 'six-month', 'annual'] as const).map(scheduleExample);
  const story: Story = { title: 'Project schedules', organizationName: 'Illustrative example', slides };
  return { ...story, designLibrary: choose(story, layouts, 'proposal') };
}
function timeline(title: string, labels: string[], dates: string[]) {
  const details = [
    'Confirm staff coverage.',
    'Log arrival and service times.',
    'Review weekday waits as well.',
    'Decide whether to renew.',
  ];
  return {
    title,
    timelineData: { events: labels.map((title, i) => ({ date: dates[i], title, description: details[i] })) },
  };
}
function layers(title: string): Partial<Frame> {
  return {
    title,
    exhibit: {
      version: 1,
      role: 'diagram',
      blocks: [
        {
          kind: 'layers',
          rows: [
            { label: 'Access', items: ['Resident portal', 'Officer console'] },
            { label: 'Case management', items: ['Form checks', 'Review queue', 'Status updates'] },
            { label: 'Records', items: ['Permit registry', 'Audit log'] },
          ],
        },
      ],
    },
  };
}
function chart(
  title: string,
  chartType: 'line' | 'bar' | 'doughnut',
  categories: string[],
  values: number[],
  name: string,
): Partial<Frame> {
  return {
    title,
    description: name,
    chartData: { chartType, categories, series: [{ name, values }], showValues: chartType !== 'doughnut' },
  };
}
export function example(d: Design, level: Density = 'normal', blind = false, phase = 0): Frame {
  const detail = d.id === 'delivery-phase';
  const frame = { type: d.kind, ...(detail ? phaseExample(phase, level) : sample(d.id)) } as Frame;
  if (frame.timelineData?.gantt) {
    if (level === 'short')
      frame.timelineData.events = frame.timelineData.events.filter(
        (e) =>
          e.kind === 'work' ||
          e.title === 'Final acceptance' ||
          e.title === 'Friday review' ||
          e.title === 'Steering committee' ||
          e.title === 'Test report' ||
          e.title === 'Pilot report',
      );
    if (level === 'dense')
      frame.timelineData.events[0].title =
        d.family === 'proposal' ? 'Agree renewal rules' : 'Map current intake';
    if (blind) frame.title = frame.title.replace('East Wharf', 'Riverside').replace('permit', 'licence');
    return frame;
  }
  if (detail) {
    if (level === 'short') delete frame.description;
    if (level === 'dense') frame.iconGridData!.items[2].desc += ' Rina records receipt in the decision log.';
  } else if (d.family === 'proposal') {
    if (level === 'short') {
      frame.title = d.id
        .split('-')
        .join(' ')
        .replace(/^./, (s) => s.toUpperCase());
      if (frame.type !== 'title') delete frame.description;
      if (d.id === 'executive-summary')
        frame.content =
          'Pilot online and counter renewals at East Wharf for 12 weeks. The fixed fee is USD 120,000.';
      if (d.id === 'relevant-credentials') frame.tableData!.rows.pop();
      if (d.id === 'delivery-risks')
        frame.tableData!.rows.forEach(
          (r) =>
            (r[2] = { Red: 'Escalate in week 1', Amber: 'Test checklist', Green: 'Book backup date' }[r[1]]!),
        );
    }
    if (level === 'dense') {
      if (d.id === 'proposal-cover') frame.description += '\nEast Wharf pilot office';
      if (d.id === 'service-analysis')
        frame.description =
          'East Wharf permit office, sample of 100 delayed market stall renewals, July to September 2026';
      if (d.id === 'solution-design')
        frame.description =
          'Ministry officers decide each renewal. They send approvals to the registry and give reasons for refusals';
      if (d.id === 'delivery-risks')
        frame.tableData!.rows.push(['Duplicate IDs', 'Amber', 'Test retries after timeouts', 'Kai Bell']);
      else if (d.id === 'relevant-credentials')
        frame.tableData!.rows.push(['West Quay, 2026', 'Assisted intake', 'Tested 40 counter renewals']);
      else if (frame.type !== 'title' && !frame.description)
        frame.description = proposalNotes[d.id]?.split('. ')[0];
    }
  } else if (level === 'short') {
    frame.title = d.id
      .split('-')
      .join(' ')
      .replace(/^./, (s) => s.toUpperCase());
    if (frame.type !== 'title') delete frame.description;
    if (frame.content) frame.content = frame.content.split('\n').slice(0, 2).join('\n');
    if (frame.tableData) frame.tableData.rows = frame.tableData.rows.slice(0, 2);
    if (frame.stats) frame.stats = frame.stats.slice(0, 2);
  }
  if (level === 'dense' && d.family !== 'proposal') {
    frame.description =
      'The review team will confirm the proposed scope with the service owner before work begins';
    if (frame.content && d.id !== 'key-personnel-cv')
      frame.content += '\nRecord the decision and review it at the next meeting.';
    if (frame.tableData)
      frame.tableData.rows.push(frame.tableData.headers.map((_, i) => (i ? 'Pending' : 'Additional review')));
  }
  if (blind) {
    // The author never receives these holdout examples or the rendering order.
    const held = JSON.stringify(frame)
      .replaceAll('East Wharf', 'Riverside')
      .replaceAll('Rina Cole', 'Joan Silva')
      .replaceAll('Kai Bell', 'Tim Loy')
      .replaceAll('Bay Council', 'City Council')
      .replaceAll('North Quay', 'Lake Park')
      .replaceAll('permit', 'licence');
    Object.assign(frame, JSON.parse(held));
    frame.title = 'District review of ' + frame.title.replace(/^./, (s) => s.toLowerCase());
  }
  frame.speakerNotes =
    (frame.speakerNotes ??
      proposalNotes[d.id] ??
      'Discuss the assumptions behind this example with the review team.') +
    '\nSource: Fictional training scenario. All clients, personnel and figures are illustrative.';
  return frame;
}
export function specimen(
  layouts: Design[],
  level: Density = 'normal',
  baseline = false,
  blind = false,
): Story {
  const family = layouts[0].family;
  let phase = 0;
  const story: Story = {
    title: names[family],
    organizationName: 'Illustrative example',
    slides: layouts.map((d) => example(d, level, blind, d.id === 'delivery-phase' ? phase++ : 0)),
  };
  if (!baseline) story.designLibrary = { ...choose(story, layouts, family)!, pinned: layouts };
  return story;
}
