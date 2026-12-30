import type { Graph } from '../pptxgen/planning';
import type { Frame } from '../pptxgen/storyboard';
import type { Density } from './catalog';
import type { View } from './views';

type Node = [label: string, detail: string, role?: Graph['nodes'][number]['role']];
type Edge = [from: number, to: number, label?: string];
type Example = {
  title: string;
  description: string;
  question: string;
  callout: string;
  note: string;
  nodes: Node[];
  edges: Edge[];
  stages?: string[];
};
function chain(first: number, last: number): Edge[] {
  return Array.from({ length: last - first }, (_, i) => [first + i, first + i + 1]);
}
const examples: Record<View, Example> = {
  'solution-overview': {
    title: 'One case service connects all three intake channels',
    description:
      'Applicants, counter staff and partner systems use the same application rules and case record.',
    question: 'Which services and controls do the channels share?',
    nodes: [
      ['Online applicants', 'Sign in through the web portal'],
      ['Counter staff', 'Use the assisted intake console'],
      ['Partner systems', 'Submit through an authenticated API'],
      [
        'Shared application and access controls',
        'The case service checks permissions, assigns a case ID and routes each request.',
      ],
      ['File checks', 'Classify and validate attachments'],
      ['Case review', 'Assign a reviewer and record decisions'],
      ['Registry integration', 'Send approved cases for registration'],
      ['Document storage', 'Private files and classification results', 'database'],
      ['Case database', 'Decisions and their audit history', 'database'],
      ['External registry', 'Registration numbers and receipts', 'document'],
    ],
    edges: [
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 4],
      [3, 5],
      [3, 6],
      [4, 7],
      [5, 8],
      [6, 9],
    ],
    callout: 'Officers make the final decision. The registry receives approved records only.',
    note: 'The eight concerns are users, channels, applications, shared services, integration, data and AI, external systems and infrastructure. Security, privacy, governance and monitoring apply across the service. The classifier suggests a file type. Staff verify it.',
  },
  'system-context': {
    title: 'The case service controls what leaves the organization',
    description: 'Three groups work on one record. Each external provider receives only the fields it needs.',
    question: 'Who exchanges information with the case service?',
    nodes: [
      ['Applicant', 'Submits a request and supporting files'],
      ['Review officer', 'Records the decision and reasons'],
      ['Service manager', 'Authorizes exceptions and reviews delays'],
      ['Case service', 'The service team owns the record, verifies access and logs each external exchange.'],
      ['Identity provider', 'Verifies the account identifier', 'input'],
      ['External registry', 'Registers approved case details', 'document'],
      ['Mail provider', 'Delivers a notice with a case reference', 'output'],
    ],
    edges: [
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 4],
      [3, 5],
      [3, 6],
    ],
    callout:
      'The mail provider receives an address and reference. Supporting files stay inside the organization.',
    note: 'The service manager can review exceptions. Only the assigned officer records the decision.',
  },
  'service-architecture': {
    title: 'One approved rule set guides every channel',
    description:
      'The policy team publishes a versioned checklist so that applicants and reviewers see the same file requirements.',
    question: 'How do rule changes reach the teams that use them?',
    nodes: [
      ['Policy team', 'Drafts a change to the file list'],
      ['Operations review', 'Resolves conflicts with existing rules', 'document'],
      ['Service owner', 'Approves the effective date and version'],
      [
        'Shared rules service',
        'Each case keeps the checklist version in force when the applicant submitted it.',
      ],
      ['Online portal', 'Shows required documents before upload', 'output'],
      ['Counter console', 'Gives staff the same checklist', 'database'],
      ['Review queue', 'Checks the case against its saved version', 'database'],
      ['Audit report', 'Links a decision to the rules in force', 'database'],
    ],
    edges: [...chain(0, 3), [3, 4], [3, 5], [3, 6], [3, 7]],
    callout: 'New cases use the approved version. An existing case keeps its original requirements.',
    note: 'The service owner must authorize a separate migration before previously submitted cases can change version.',
  },
  'integration-architecture': {
    title: 'How a worker registers an approved case',
    description: 'The case service saves the approval before a background worker sends it to the registry.',
    question: 'How can the service recover from an interrupted transfer?',
    nodes: [
      ['1   Approval', 'The officer signs the decision and records the case ID.'],
      ['2   Event queue', 'The service adds a job with that ID to the queue.', 'database'],
      ['3   Worker', 'One worker claims the job and checks for an existing receipt.'],
      ['4   Registry', 'The registry accepts a new approval or returns the earlier receipt.', 'document'],
      ['5   Receipt check', 'The worker matches the receipt to the original case ID.', 'database'],
      ['6   Confirmation', 'The service records completion and notifies the applicant.', 'output'],
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3, 'HTTPS'],
      [3, 4],
      [4, 5],
    ],
    callout:
      'After a timeout, the worker checks for a receipt before retrying. Operations investigates after three failed attempts.',
    note: 'A worker can claim the job again after its lease expires. The service accepts completion from the current lease holder only.',
  },
  'data-architecture': {
    title: 'How three sources support a case decision',
    description:
      'Each source follows its own validation path. Officers can trace the evidence back to the original record.',
    question: 'Which checks make each source usable?',
    stages: ['Source', 'Preparation', 'Verification', 'Decision evidence'],
    nodes: [
      ['Application form', 'Applicant details and request type'],
      ['Field checks', 'Normalize dates and addresses'],
      ['Identity match', 'Compare the applicant ID with the account'],
      ['Verified applicant', 'Account and case reference'],
      ['Uploaded files', 'Documents attached to the case'],
      ['File extraction', 'Read document type and expiry date'],
      ['Officer review', 'Check quality and flag missing pages'],
      ['Accepted documents', 'Reviewed file versions'],
      ['Registry entry', 'Existing registration number'],
      ['Authorized lookup', 'Limit the request to the case scope', 'document'],
      ['Record match', 'Check the registration and owner', 'document'],
      ['Confirmed status', 'Registry result and lookup date'],
    ],
    edges: [...chain(0, 3), ...chain(4, 7), ...chain(8, 11)],
    callout:
      'Officers return incomplete files for correction. A missing registry match requires a separate review.',
    note: 'Each row describes an independent source. The reviewer checks all required evidence before signing the decision.',
  },
  'deployment-architecture': {
    title: 'The gateway separates public traffic from private services',
    description:
      'Only the gateway accepts public connections. The application reaches storage and workers over a private network.',
    question: 'Where do processes run and how will the service recover?',
    nodes: [
      ['Web and API clients', 'Connect over HTTPS', 'input'],
      ['Public gateway', 'Terminates TLS and routes requests'],
      ['Application runtime', 'Checks permissions and starts jobs'],
      [
        'Private service network',
        'Network rules restrict each connection to the services and ports the application needs.',
      ],
      ['Case database', 'Stores records and decisions', 'database'],
      ['File storage', 'Keeps attachments and versions', 'database'],
      ['Queue', 'Holds pending jobs and retry counts', 'database'],
      ['Workers', 'Process files and send notices', 'output'],
      ['Optional adapter', 'Connects to the external registry', 'document'],
    ],
    edges: [...chain(0, 3), [3, 4], [3, 5], [3, 6], [3, 7], [3, 8]],
    callout:
      'Operations restores the database and files together, then checks pending jobs before restarting workers.',
    note: 'Recovery tests use an isolated environment. Reconcile completed transfers against registry receipts before resuming the queue.',
  },
  'security-architecture': {
    title: 'An officer can open only an assigned case',
    description: 'The service verifies the session and checks the current assignment for each request.',
    question: 'What happens when an officer requests a case outside their role?',
    nodes: [
      ['Officer sign-in', 'The officer opens the staff console.'],
      ['Identity check', 'The identity service verifies the account.', 'database'],
      ['Session token', 'The console sends a signed token with the case ID.', 'database'],
      ['Access policy', 'The API checks the role and the current assignment.'],
      ['Case lookup', 'The service fetches only the authorized record.', 'database'],
      ['Field filtering', 'The API removes restricted contact details.', 'database'],
      ['Access log', 'The log records the officer, time and case ID.', 'database'],
      ['Officer view', 'The console displays the permitted fields.', 'output'],
    ],
    edges: [...chain(0, 2), [2, 3], [3, 4, 'Allowed'], ...chain(4, 7)],
    callout:
      'If access fails, the API stops before reading the case and logs the denial without copying personal details.',
    note: 'The visible path shows a permitted request. Assignment changes take effect on the next request.',
  },
  'solution-design': {
    title: 'How a renewal reaches the permit registry',
    description: 'One case ID connects the application, the officer’s decision and the registration receipt.',
    question: 'How does a resident correct a missing file without opening a second case?',
    nodes: [
      ['Resident portal', 'The resident submits the renewal and files.'],
      ['Case service', 'The service assigns a case ID.', 'database'],
      ['File check', 'Does the case include every required file?', 'decision'],
      ['Officer review', 'An officer checks eligibility and signs the approval.'],
      ['Registration request', 'The service sends the approved case ID.'],
      ['Permit registry', 'The registry issues a permit number.', 'document'],
      ['Case record', 'The service saves the receipt and decision date.', 'database'],
      ['Resident notice', 'The resident receives the permit reference.', 'output'],
    ],
    edges: [[0, 1], [1, 2], [2, 3, 'Yes'], [2, 0, 'No, add files'], ...chain(3, 7)],
    callout:
      'The resident adds missing files under the original case ID. Officers record refusals without contacting the registry.',
    note: 'After a timeout, check the registry for the existing permit ID before resending an approval.',
  },
};

export function architectureExample(id: string, level: Density, blind: boolean): Frame | undefined {
  if (!Object.hasOwn(examples, id)) return;
  const s = examples[id as View];
  const key = (i: number) => 'part' + (i + 1);
  const g: Graph = {
    kind: 'graph',
    title: s.stages?.join(' → '),
    nodes: s.nodes.map(([label, detail, role], i) => ({
      id: key(i),
      label,
      role,
      detail: level === 'short' ? undefined : detail,
    })),
    edges: s.edges.map(([from, to, label]) => ({ from: key(from), to: key(to), label })),
  };
  return {
    type: 'exhibit',
    title: blind ? 'Pilot review of ' + s.title.charAt(0).toLowerCase() + s.title.slice(1) : s.title,
    description: level === 'dense' ? s.description + ' ' + s.question : s.description,
    exhibit: { version: 1, role: 'diagram', question: s.question, blocks: [g], callout: s.callout },
    speakerNotes: s.note + '\nIllustrative example. All operating rules are fictional.',
  };
}
