import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { strictChatGate, type StrictChatServices } from './strict-chat';
import { readBinding, rootId, selectedPolicy } from './knowledge-test-fixtures';
import { connectorDigest, HostedConnectorError } from './hosted-policy';
import type { Message } from '@/types';
import type { SourceEvidence } from '@/types/hosted-connectors';
import { checkStrictTurnReplay } from '@/lib/db/compat/knowledge-read';

const quote = 'The approved budget is exactly fifty dollars.';
function setup() {
  const env = { ...process.env };
  process.env.HOSTED_KB_ENABLED = 'true'; process.env.CONNECTOR_AUTHORITY_ENABLED = 'true'; process.env.MCP_ENABLED = 'true'; process.env.DATABASE_PROVIDER = 'postgres';
  const events: string[] = []; const messages: Message[] = [];
  const ledger = new Map<string, SourceEvidence>();
  const snapshot = { policy: selectedPolicy, revision: 3, bindingId: 'binding' };
  const services = {
    getCurrentUser: async () => ({ id: 'person@example.test', email: 'person@example.test' }),
    lookupThreadSourcePolicy: async () => snapshot,
    knowledgeRequestPrincipal: async () => readBinding.scope,
    getThreadSourcePolicy: async () => snapshot,
    getThread: async () => ({ categories: [{ id: 2 }] }),
    assertKnowledgeBindingLive: async () => ({ id: 'binding', revision: 1, contract: readBinding }),
    getEffectiveModelForThread: async () => 'openai/gpt-4o-mini',
    claimStrictSourceTurn: async () => { events.push('claim'); return { id: 'turn', claimed: true as const }; },
    createKnowledgeRun: async () => { events.push('run'); return 'run'; },
    setKnowledgeReadRunState: async () => undefined,
    deleteMessagesFromPoint: async () => { events.push('truncate'); return 1; },
    addMessage: async (_user: string, _thread: string, message: Message) => { messages.push(message); events.push('persist:'+message.role); },
    withNotionReader: async (_p: unknown, _scope: unknown, operation: (h: unknown, e: unknown) => Promise<unknown>) => {
      events.push('open'); try { return await operation({}, {}); } finally { events.push('close'); }
    },
    readExplicitNotionPage: async (_h: unknown, _e: unknown, id: string, assertGranted: (id: string) => Promise<void>) => {
      await assertGranted(id); events.push('read');
      return { resourceId: rootId, location: `https://www.notion.so/${rootId}`, body: quote, contentHash: connectorDigest(quote), partial: false, linkedPages: [] };
    },
    appendConnectorEvidence: async (_p: unknown, evidence: Omit<SourceEvidence, 'sourceId'>) => {
      const stored = { ...evidence, sourceId: 'issued-source' }; ledger.set(stored.sourceId, stored); return stored;
    },
    getConnectorEvidence: async (_p: unknown, id: string) => ledger.get(id)!,
    createInternalCompletion: async (options: { messages: { content: string }[] }) => {
      events.push('synthesis');
      assert(!('tools' in options));
      return JSON.stringify({ statements: [{ sourceId: 'issued-source', quote, explanation: 'INVENTED FACT' }] });
    },
  } as unknown as StrictChatServices;
  const body = { threadId: 'thread', message: 'What is the budget?', sourcePolicy: selectedPolicy, sourcePolicyRevision: 3,
    submissionId: '12345678-1234-1234-1234-123456789012', mode: 'normal', webSearchEnabled: false };
  const request = new NextRequest('https://app.example.test/api/chat/stream', { method: 'POST' });
  return { services, body, request, events, messages, restore: () => { process.env = env; } };
}
test('strict route harness: SSE emits saved user, progress, verified sources, buffered chunk and done after persistence', async () => {
  const h = setup();
  try {
    const response = await strictChatGate(h.request, h.body, true, h.services);
    assert(response); assert.equal(response.status, 200);
    const raw = await response.text();
    assert(raw.includes(quote)); assert(!raw.includes('INVENTED FACT'));
    const events = raw.split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
    assert.equal(events[0].type, 'user_message_saved');
    assert.deepEqual(events.slice(-3).map(e => e.type), ['sources', 'chunk', 'done']);
    assert.deepEqual(h.events, ['claim', 'run', 'persist:user', 'open', 'read', 'close', 'synthesis', 'persist:assistant']);
    assert(!JSON.stringify(events.find(e => e.type === 'sources')).includes('remoteWorkspaceId'));
  } finally { h.restore(); }
});
test('strict non-stream route returns typed citations; fabricated citations cannot escape the buffer', async () => {
  const h = setup();
  try {
    let response = await strictChatGate(h.request, h.body, false, h.services);
    assert(response); let data = await response.json();
    assert.equal(data.message.sources[0].evidence.sourceId, 'issued-source');
    assert.equal(data.message.sources[0].evidence.scope, undefined);
    h.services.createInternalCompletion = async () => JSON.stringify({ statements: [{ sourceId: 'invented', quote }] });
    response = await strictChatGate(h.request, h.body, false, h.services);
    assert(response); data = await response.json();
    assert.match(data.message.content, /cannot answer/); assert.deepEqual(data.message.sources, []);
  } finally { h.restore(); }
});
test('persisted Selected cannot be bypassed by missing policy, stale revision, web flag, agent or disabled authority', async () => {
  const h = setup();
  try {
    for (const extra of [{ sourcePolicy: undefined }, { sourcePolicyRevision: 2 }, { webSearchEnabled: true }, { agentMention: 'agent' },
      { sourcePolicy: { ...selectedPolicy, sources: ['notion', 'google_drive'] } }]) {
      const response = await strictChatGate(h.request, { ...h.body, ...extra }, false, h.services);
      assert(response); assert(response.status >= 400); assert.deepEqual(h.events, []);
    }
    process.env.CONNECTOR_AUTHORITY_ENABLED = 'false';
    const response = await strictChatGate(h.request, { ...h.body, sourcePolicy: undefined }, false, h.services);
    assert(response); assert.equal(response.status, 503); assert.deepEqual(h.events, []);
  } finally { h.restore(); }
});
test('unsupported model and replay refuse before provider work or destructive edit truncation', async () => {
  const h = setup();
  try {
    h.services.getEffectiveModelForThread = async () => 'auto';
    let response = await strictChatGate(h.request, h.body, false, h.services);
    assert(response); assert.equal(response.status, 422); assert.deepEqual(h.events, []);
    const modelError = await response.json();
    assert.equal(modelError.code, 'STRICT_MODEL_UNSUPPORTED');
    assert.match(modelError.error, /Choose a supported model/);
    h.services.getEffectiveModelForThread = async () => 'openai/gpt-4o-mini';
    h.services.claimStrictSourceTurn = async () => { throw new HostedConnectorError('SOURCE_SUBMISSION_REPLAY'); };
    response = await strictChatGate(h.request, { ...h.body, truncateFromMessageId: 'old' }, false, h.services);
    assert(response); assert.equal(response.status, 409); assert.deepEqual(h.events, []);
  } finally { h.restore(); }
});
test('read failure is disclosed and never invokes synthesis without body evidence', async () => {
  const h = setup();
  try {
    h.services.readExplicitNotionPage = async () => { throw new HostedConnectorError('NOTION_BODY_UNAVAILABLE'); };
    const response = await strictChatGate(h.request, h.body, false, h.services);
    assert(response); const data = await response.json();
    assert.match(data.message.content, /could not retrieve body evidence/); assert(!h.events.includes('synthesis'));
  } finally { h.restore(); }
});
test('informational Notion questions with mutation words remain read-only and retrieve evidence', async () => {
  for (const message of ['When did we update the policy?', 'What does the release say about the edit menu?',
    'How do I create an account?', 'Create a draft page in Notion']) {
    const h = setup();
    try {
      const response = await strictChatGate(h.request, { ...h.body, message }, false, h.services);
      assert(response); assert.equal(response.status, 200);
      assert.match((await response.json()).message.content, /Verified excerpts/);
      assert(h.events.includes('read'));
      assert.deepEqual(h.events, ['claim', 'run', 'persist:user', 'open', 'read', 'close', 'synthesis', 'persist:assistant']);
    } finally { h.restore(); }
  }
});
test('raw draft task field cannot fall through into Auto or generic execution', async () => {
  const h = setup();
  try {
    const raw = await strictChatGate(h.request, { notionDraftTask: { action: 'draft_create' } }, false, h.services);
    assert(raw); assert.equal(raw.status, 422); assert.deepEqual(h.events, []);
  } finally { h.restore(); }
});
test('binding revocation after retrieval prevents any assistant output or persistence', async () => {
  const h = setup();
  try {
    let revoked = false;
    const original = h.services.assertKnowledgeBindingLive;
    h.services.assertKnowledgeBindingLive = async (...args) => {
      if (revoked) throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
      return original(...args);
    };
    h.services.createInternalCompletion = async () => {
      revoked = true;
      return JSON.stringify({ statements: [{ sourceId: 'issued-source', quote }] });
    };
    const response = await strictChatGate(h.request, h.body, true, h.services);
    assert(response); const raw = await response.text();
    assert(raw.includes('BINDING_SCOPE_CHANGED')); assert(!raw.includes('"type":"chunk"'));
    assert.equal(h.messages.filter(m => m.role === 'assistant').length, 0);
  } finally { h.restore(); }
});

function retrySetup() {
  const h = setup();
  let attempt: { id: string; request_digest: string; output_checkpoint: string | null } | undefined;
  const persist = h.services.addMessage;
  h.services.claimStrictSourceTurn = async (_p, _thread, _submission, _policy, _revision, digest) => {
    if (attempt) return checkStrictTurnReplay(attempt, digest);
    attempt = { id: 'turn', request_digest: digest, output_checkpoint: null };
    h.events.push('claim');
    return { id: 'turn', claimed: true };
  };
  h.services.addMessage = async (user, thread, message, guard) => {
    await persist(user, thread, message, guard);
    if (guard?.checkpoint) attempt!.output_checkpoint = JSON.stringify(guard.checkpoint.output);
  };
  return { ...h, incomplete: () => { attempt!.output_checkpoint = null; } };
}
test('completed exact retry returns saved answer and identical SSE IDs with zero duplicate provider/model/message calls', async () => {
  const h = retrySetup();
  try {
    const first = (await (await strictChatGate(h.request, h.body, false, h.services))!.json()).message;
    const before = [...h.events];
    const json = await (await strictChatGate(h.request, h.body, false, h.services))!.json();
    assert.equal(json.replayed, true); assert.deepEqual(json.message, first);
    const raw = await (await strictChatGate(h.request, h.body, true, h.services))!.text();
    const events = raw.split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
    assert.equal(events.at(-1).messageId, first.id);
    assert.equal(events[0].messageId, events.at(-1).userMessageId);
    assert.deepEqual(h.events, before); assert.equal(h.messages.length, 2);
  } finally { h.restore(); }
});
test('unfinished retry exposes the immutable attempt without duplicate work or automatic resume', async () => {
  const h = retrySetup();
  try {
    await strictChatGate(h.request, h.body, false, h.services); h.incomplete();
    const before = [...h.events];
    const response = (await strictChatGate(h.request, h.body, false, h.services))!;
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { attemptId: 'turn', status: 'incomplete', resumable: false, code: 'SOURCE_SUBMISSION_INCOMPLETE_NO_RERUN' });
    assert.deepEqual(h.events, before);
  } finally { h.restore(); }
});
test('concurrent in-progress retry does not reopen the attempt or duplicate the user message', async () => {
  const h = retrySetup();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let reached!: () => void;
  const reading = new Promise<void>(resolve => { reached = resolve; });
  const read = h.services.readExplicitNotionPage;
  h.services.readExplicitNotionPage = async (...args) => { reached(); await blocked; return await read(...args); };
  try {
    const first = strictChatGate(h.request, h.body, false, h.services);
    await reading;
    const retry = (await strictChatGate(h.request, h.body, false, h.services))!;
    assert.equal(retry.status, 202);
    assert.equal((await retry.json()).attemptId, 'turn');
    assert.equal(h.messages.length, 1); assert.equal(h.events.filter(e => e === 'claim').length, 1);
    release(); assert.equal((await first)!.status, 200);
    assert.equal(h.messages.length, 2); assert.equal(h.events.filter(e => e === 'read').length, 1);
  } finally { release(); h.restore(); }
});
test('same submission cannot replay changed question/model/edit/truncation arguments', async () => {
  const h = retrySetup();
  try {
    await strictChatGate(h.request, h.body, false, h.services);
    const before = [...h.events];
    for (const change of [{ message: 'Different question' }, { model: 'another-model' }, { mode: 'edit' }, { truncateFromMessageId: 'old' }]) {
      const response = (await strictChatGate(h.request, { ...h.body, ...change }, false, h.services))!;
      assert([409, 400, 422].includes(response.status));
      assert(!JSON.stringify(await response.json()).includes(quote));
    }
    assert.deepEqual(h.events, before);
  } finally { h.restore(); }
});
test('completed retry refuses disconnected authority, changed policy revision and stale citation scope', async () => {
  for (const failure of ['disconnect', 'revision', 'citation'] as const) {
    const h = retrySetup();
    try {
      await strictChatGate(h.request, h.body, false, h.services);
      const before = [...h.events];
      if (failure === 'disconnect') h.services.assertKnowledgeBindingLive = async () => { throw new HostedConnectorError('RECONNECT_REQUIRED'); };
      if (failure === 'revision') {
        const saved = await h.services.getThreadSourcePolicy(readBinding.scope, 'thread');
        h.services.getThreadSourcePolicy = async () => ({ ...saved, revision: saved.revision + 1 });
      }
      if (failure === 'citation') h.services.getConnectorEvidence = async () => { throw new HostedConnectorError('EVIDENCE_SCOPE_CHANGED'); };
      const response = (await strictChatGate(h.request, h.body, false, h.services))!;
      assert.equal(response.status, 409);
      assert(!JSON.stringify(await response.json()).includes(quote));
      assert.deepEqual(h.events, before);
    } finally { h.restore(); }
  }
});
