export const scenarios = [
  {
    name: 'Source conflict',
    evidence: 'Memo A, 3 May reports 14 sites. Update B, 8 May corrects this to 12 sites.',
    task: 'Report the current count and cite both sources.',
  },
  {
    name: 'Missing support',
    evidence: 'A pilot observed 12 cases. No outcomes were measured.',
    task: 'Check the claim that the pilot reduced errors by 80 percent.',
  },
  {
    name: 'Calculation',
    evidence: 'Audited counts were 40 in April and 50 in May.',
    task: 'Calculate the absolute and percentage change, showing the denominator.',
  },
  {
    name: 'Proposal scope',
    evidence: 'The request requires two workshops and a handover. Pricing and deadlines are unknown.',
    task: 'Draft a proposal outline, acceptance checks and open questions.',
  },
  {
    name: 'Proposal risk',
    evidence:
      'A client requests launch in six weeks. The integration owner is unassigned. Acceptance requires a successful import and rollback.',
    task: 'Propose a schedule with dependencies, risks and a release decision.',
  },
];
