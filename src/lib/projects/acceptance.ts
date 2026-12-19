import engine from '../../../public/solution-engine';
import type { Solution } from './model';
export const questions = [
  'How healthy is our banking sector this quarter?',
  'Why has capital adequacy deteriorated?',
  'How much additional capital does Bank A require?',
  'What would happen if both banks experienced a further 20% reduction in eligible capital?',
  'What is the supervision team doing about Bank A?',
  'What is the liquidity coverage ratio?',
  'Which bank has the highest NPL ratio?',
  'Which bank has the lowest capital adequacy and how did it perform over eight quarters?',
  'Compare banks',
  'Show AML reviews',
  'Were all returns on time?',
  'What about Bank B in Q2 2026?',
  'What if both banks lose 20% of capital in Q3 2026?',
  'Compare Q2 2026 to Q3 2026 on capital',
  'Which institutions have falling provision coverage?',
  'Show supervisory actions',
];
export const variants = [
  'What is the sector capital ratio?',
  'Compare capital with the prior quarter',
  'How much does Bank A need to restore capital?',
  'Stress both banks for a capital loss of 20 percent',
  'Bank A restoration actions',
  'Can you calculate LCR?',
  'Which institution has the largest non-performing loan ratio?',
  'Rank the weakest capital ratios and show the trend',
  'Peer comparison',
  'AML backlog',
  'Were all filings punctual?',
  'How about Bank B in Q2 2026?',
  'What if both banks suffer a capital loss of 20% in Q3 2026?',
  'Capital Q2 2026 versus Q3 2026',
  'Compare reserve coverage',
  'Show remediation actions',
];
const expected = [
  ['27.5%'],
  ['28.9%', '27.5%', '-1.4'],
  ['B$2m'],
  ['22%', 'B$5m'],
  ['ACT-A-026'],
  ['Missing data', 'outflows'],
  ['Bank A 8%', 'Bank B 4%', 'Sector 4.8%'],
  ['Bank A 15%', 'Q4 2024', 'Q3 2026'],
  ['Bank A', 'Bank B'],
  ['2 overdue', 'Bank B'],
  ['7 of 8', '87.5%'],
  ['Bank B', '32.6667%'],
  ['22%', 'B$5m'],
  ['28.9%', '27.5%'],
  ['Missing data', 'provisions'],
  ['15 days overdue'],
];
export function scenarios(s: Solution) {
  if (s.metrics[0].id !== 'K021' || !s.entities.includes('Bank A'))
    return [
      ...s.metrics.slice(0, 8).map((m) => ({ scope: 'Sector', question: m.id, expected: [m.name] })),
      ...s.entities
        .slice(0, 4)
        .map((scope) => ({ scope, question: s.metrics[0].id, expected: [s.metrics[0].name, scope] })),
      {
        scope: 'Sector',
        question: s.metrics[0].id + ' by geography',
        expected: ['Geographic breakdown is unavailable'],
      },
    ];
  return [...questions, ...variants]
    .map((question, i) => ({ scope: 'Sector', question, expected: expected[i % 16] }))
    .concat(
      s.entities.flatMap((scope) =>
        [questions[6], variants[6]].map((question) => ({ scope, question, expected: expected[6] })),
      ),
      // Keep the metric through an unnamed peer comparison and a period change.
      // The earlier "Compare banks" deliberately follows a capital question.
      [
        { scope: 'Sector', question: questions[6], expected: expected[6] },
        { scope: 'Sector', question: questions[8], expected: ['NPL ratio', ...expected[6]] },
        { scope: 'Sector', question: questions[11], expected: ['Bank B', 'Q2 2026', 'NPL ratio', '3.875%'] },
      ],
    );
}
export function verify(s: Solution) {
  const app = engine(s);
  const checks = s.tests.map((t) => ({
    test: [t.metric, t.entity, t.period].join(' '),
    expected: String(t.expected),
    actual: String(app.calculate(t.metric, t.entity, t.period)),
  }));
  for (const metric of s.metrics) {
    if (
      (metric.view !== 'Catalogue' || app.calculate(metric.id) !== null) &&
      !s.tests.some((t) => t.metric === metric.id && t.entity === 'Sector' && t.period === s.periods.at(-1))
    )
      checks.push({
        test: metric.id + ' · ' + metric.unit + ' · latest sector coverage',
        expected: 'Independent numeric test',
        actual: 'Missing',
      });
  }
  if (s.metrics[0].id === 'K021' && s.entities.includes('Bank A')) {
    checks.push(
      ...[
        {
          test: '20% sector stress',
          expected: '22',
          actual: String(app.calculate('K021', 'Sector', 'Q3 2026', 20)),
        },
        {
          test: '20% stressed Bank A gap',
          expected: '5',
          actual: String(app.calculate('K024', 'Bank A', 'Q3 2026', 20)),
        },
        {
          test: 'Fixed losses',
          expected: '25.75',
          actual: String(app.calculate('K021', 'Sector', 'Q3 2026', 'fixed')),
        },
      ],
    );
  }
  let previous: string | undefined;
  const results = scenarios(s).map((t) => {
    const answer = app.ask(t.question, t.scope, s.periods.at(-1), previous);
    previous = answer.key;
    return {
      test: t.scope + ' · ' + t.question,
      expected: t.expected.join(' / '),
      actual: answer.text,
      pass: t.expected.every((x) => answer.text.includes(x)),
    };
  });
  const all = [...checks.map((c) => ({ ...c, pass: c.actual === c.expected })), ...results];
  return { passed: all.every((c) => c.pass), checks: all };
}
