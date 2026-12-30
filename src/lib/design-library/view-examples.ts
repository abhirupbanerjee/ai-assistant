import { architectureExample } from './architecture-examples';
import type { Block, Graph } from '../pptxgen/planning';
import type { Frame } from '../pptxgen/storyboard';
import type { Density } from './catalog';
type Node = Graph['nodes'][number];
function list(title: string, rows: [string, string, Node['icon']?][]): Block {
  return { kind: 'list', title, items: rows.map(([label, detail, icon]) => ({ label, detail, icon })) };
}
function page(title: string, question: string, blocks: Block[], note: string, weights?: number[]): Frame {
  return {
    type: 'exhibit',
    title,
    speakerNotes: note,
    exhibit: {
      version: 1,
      question,
      blocks,
      ...(weights ? { layout: 'columns', weights } : { role: 'diagram' }),
    },
  };
}
const views: Record<string, () => Frame> = {
  'priority-actions': () =>
    page(
      'Missing documents need the first fix',
      'Which issue should the team address first?',
      [
        {
          kind: 'table',
          headers: ['Cause', 'Cases', 'Owner'],
          rows: [
            ['Missing files', '32', 'Intake'],
            ['Wrong address', '12', 'Review'],
            ['Other', '6', 'Support'],
          ],
          highlight: 0,
        },
        list('Next actions', [
          ['Intake', 'Test a checklist at submission.'],
          ['Review', 'Verify addresses before dispatch.'],
          ['Support', 'Classify the six remaining cases.'],
        ]),
      ],
      'Of 50 returned requests in April, 32 lacked a file. Intake will compare return rates after four weeks.',
      [3, 2],
    ),
  'measure-definition': () =>
    page(
      'How we measure first-pass completion',
      'Which cases count toward the rate?',
      [
        {
          kind: 'equation',
          title: 'April completion rate (84 ÷ 100)',
          items: [
            { label: 'Complete on first review', value: '84' },
            { label: 'Cases reviewed', value: '100' },
            { label: 'First-pass rate', value: '84%' },
          ],
        },
        list('Counting rules', [
          ['Numerator', 'Count cases that passed without rework.'],
          ['Denominator', 'Count each case once at its first review.'],
          ['Owner', 'Operations checks the case log monthly.'],
        ]),
      ],
      'Divide the number complete on first review by the number first reviewed in April. Exclude open cases awaiting review.',
      [1, 1],
    ),
  'explain-difference': () =>
    page(
      'Extra checks explain two of the three added days',
      'Which steps account for the gap?',
      [
        {
          kind: 'chart',
          chartType: 'bar',
          categories: ['Planned', 'Actual'],
          series: [{ name: 'Working days', values: [5, 8] }],
          showValues: true,
        },
        list('Where time increased', [
          ['Two days for checks', 'Reviewers requested missing files.'],
          ['One day for handoff', 'Approved files waited for the next batch.'],
        ]),
      ],
      'The April sample used working days throughout. The two steps ran in sequence, so their delays add to three days.',
      [1, 1],
    ),
  'role-interaction': () =>
    page(
      'Review starts when intake hands over a complete file',
      'What must the receiving team accept?',
      [
        {
          kind: 'steps',
          title: 'Case handoff',
          items: [
            { label: 'Intake', detail: 'Log the case and attach the files.' },
            { label: 'Reviewer', detail: 'Check the file list and accept the case.' },
            { label: 'Records officer', detail: 'Archive the signed decision.' },
          ],
        },
        list('If a check fails', [
          ['Missing file', 'Intake contacts the applicant under the same case ID.'],
          ['Unsigned decision', 'The records officer returns the case to the reviewer.'],
        ]),
      ],
      'The sending team keeps responsibility until the receiving team records acceptance.',
      [1, 1],
    ),
};
export function viewExample(id: string, level: Density, blind: boolean) {
  if (!Object.hasOwn(views, id)) return architectureExample(id, level, blind);
  const frame = views[id]();
  if (level === 'short')
    for (const b of frame.exhibit!.blocks) {
      if (b.kind === 'graph') for (const n of b.nodes) delete n.detail;
      if (b.kind === 'list') for (const i of b.items) delete i.detail;
    }
  if (level === 'dense') frame.description = frame.exhibit!.question;
  if (blind) frame.title = 'Pilot review of ' + frame.title.charAt(0).toLowerCase() + frame.title.slice(1);
  frame.speakerNotes += '\nIllustrative example. All figures and operating rules are fictional.';
  return frame;
}
