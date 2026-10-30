import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { strictChatGate, type StrictChatServices } from './strict-chat';
import { readDriveFile } from './drive-reader';
import { connectorDigest, HostedConnectorError } from './hosted-policy';
import { readBinding, rootId } from './knowledge-test-fixtures';
import type { DriveBinding, DriveProvider } from '@/lib/db/drive-bindings-types';
import type { ConnectorSource, ProviderBindingSelection, SourceEvidence, SourcePolicy } from '@/types/hosted-connectors';
import type { Message, Source } from '@/types';

const googleId = 'google_approved_file_12345';
const oneId = 'approved-drive/approved-item';
const quotes: Record<ConnectorSource, string> = {
  google_drive: 'The Google approved budget is exactly fifty dollars.',
  onedrive: 'The OneDrive approved deadline is the first of December.',
  notion: 'The Notion approved owner is the finance department.',
};
const privateTail = 'UNSELECTED_PRIVATE_EXCERPT_TAIL';
const invented = 'INVENTED_OUTSIDE_FACT_DO_NOT_RELEASE';
const googleBase = `https://www.googleapis.com/drive/v3/files/${googleId}`;
const oneBase = 'https://graph.microsoft.com/v1.0/drives/approved-drive/items/approved-item';
const metadataRoutes = {
  google_drive: `${googleBase}?fields=id,name,mimeType,modifiedTime,webViewLink,trashed,size`,
  onedrive: `${oneBase}?$select=id,name,file,size,parentReference,deleted,folder,remoteItem,webUrl,@microsoft.graph.downloadUrl`,
};
const flags = ['HOSTED_KB_ENABLED', 'CONNECTOR_AUTHORITY_ENABLED', 'MCP_ENABLED', 'DATABASE_PROVIDER'] as const;
type Phase = 'metadata' | 'content';
type Snapshot = { policy: SourcePolicy; revision: number; providerBindings: ProviderBindingSelection };
type RunContract = Parameters<StrictChatServices['createStrictReadRun']>[1];
type RunStatus = Parameters<StrictChatServices['setStrictReadRunState']>[2];
type RunSummary = Parameters<StrictChatServices['setStrictReadRunState']>[3];

/** All effects are injected. In particular the actual reader can ONLY use the mock fetch below.
 * Top-level tests run serially (node:test default), since feature flags are process-wide.
 */
function setup(t: TestContext, sources: ConnectorSource[] = ['google_drive', 'onedrive']) {
  const previous = new Map(flags.map(key => [key, process.env[key]]));
  process.env.HOSTED_KB_ENABLED = 'true';
  process.env.CONNECTOR_AUTHORITY_ENABLED = 'true';
  process.env.MCP_ENABLED = 'true';
  process.env.DATABASE_PROVIDER = 'postgres';
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const events: string[] = [];
  const messages: Message[] = [];
  const ledger = new Map<string, SourceEvidence>();
  const bindings = new Map<string, DriveBinding>();
  for (const provider of ['google_drive', 'onedrive'] as const) {
    bindings.set(provider, { id: `${provider}-binding`, revision: 7, provider, categoryId: 2,
      resourceIds: [provider === 'google_drive' ? googleId : oneId], accountId: `${provider}-account`,
      accountFingerprint: `PRIVATE_${provider}_FINGERPRINT` });
  }
  const initial: Snapshot = { policy: { version: 1, mode: 'selected', sources, webEnabled: false }, revision: 3,
    providerBindings: Object.fromEntries(sources.map(provider => [provider, `${provider}-binding`])) };
  const state = {
    snapshot: structuredClone(initial), categories: [{ id: 2 }], turnId: '', turnCounter: 0,
    notionLive: true, googleDoc: false,
    failures: new Map<DriveProvider, 'unsupported' | 'unreadable' | 'empty' | 'unsafe-error'>(),
    bindingErrors: new Map<DriveProvider, string>(), tokenErrors: new Map<DriveProvider, string>(),
    afterNetwork: undefined as undefined | ((provider: DriveProvider, phase: Phase) => void),
    afterSynthesis: undefined as undefined | (() => void),
    beforeLedger: undefined as undefined | ((id: string) => void),
    synthesis: undefined as undefined | (() => string),
  };
  const requests: { url: string; provider: DriveProvider; phase: Phase }[] = [];
  const runs: RunContract[] = [];
  const settlements: { status: RunStatus; summary: RunSummary }[] = [];
  const tokenCalls: DriveProvider[] = [];
  const token = (provider: DriveProvider) => `PRIVATE_${provider}_ACCESS_TOKEN`;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const provider: DriveProvider = url.startsWith(googleBase) ? 'google_drive' : 'onedrive';
    const phase: Phase = url === metadataRoutes[provider] ? 'metadata' : 'content';
    const expectedContent = provider === 'google_drive'
      ? state.googleDoc ? `${googleBase}/export?mimeType=text%2Fplain` : `${googleBase}?alt=media`
      : 'https://tenant.sharepoint.com/approved-file?signature=metadata-A';
    assert.equal(url, phase === 'metadata' ? metadataRoutes[provider] : expectedContent, 'no discovery, linked URLs, or unapproved IDs');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.cache, 'no-store');
    assert.equal(new Headers(init?.headers).get('authorization'), provider === 'onedrive' && phase === 'content' ? null : `Bearer ${token(provider)}`);
    assert(init?.signal);
    // Both bindings and token bridges MUST finish preflight even before the first metadata request.
    for (const selected of sources.filter(p => p !== 'notion')) {
      assert(events.includes(`preflight:${selected}`));
      assert(events.includes(`token:${selected}`));
    }
    requests.push({ url, provider, phase });
    events.push(`fetch:${provider}:${phase}`);
    const failure = state.failures.get(provider);
    let response: Response;
    if (phase === 'metadata') {
      const mimeType = failure === 'unsupported' ? 'application/pdf'
        : provider === 'google_drive' && state.googleDoc ? 'application/vnd.google-apps.document' : 'text/plain';
      response = Response.json(provider === 'google_drive'
        ? { id: googleId, name: 'Approved Google file', mimeType, trashed: false }
        : { id: 'approved-item', name: 'Approved OneDrive file', file: { mimeType }, parentReference: { driveId: 'approved-drive' }, '@microsoft.graph.downloadUrl': 'https://tenant.sharepoint.com/approved-file?signature=metadata-A' });
    } else if (failure === 'unsafe-error') {
      throw new Error('https://tenant.sharepoint.com/private?sig=SECRET_SIGNED_URL');
    } else {
      response = new Response(failure === 'empty' ? '  ' : `${quotes[provider]}\n${privateTail}`, {
        status: failure === 'unreadable' ? 403 : 200, headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    state.afterNetwork?.(provider, phase);
    return response;
  };
  const services = {
    getCurrentUser: async () => ({ id: 'person@example.test', email: 'person@example.test' }),
    lookupThreadSourcePolicy: async () => structuredClone(state.snapshot),
    knowledgeRequestPrincipal: async () => ({ userId: 1, organizationId: 1 }),
    getThreadSourcePolicy: async () => structuredClone(state.snapshot),
    getThread: async () => ({ categories: structuredClone(state.categories) }),
    assertKnowledgeBindingLive: async () => {
      if (!state.notionLive) throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
      events.push('notion:live');
      return { id: 'notion-binding', revision: 1, contract: structuredClone(readBinding) };
    },
    assertDriveBindingLive: async (_p: unknown, id: string, revision?: number) => {
      const binding = [...bindings.values()].find(b => b.id === id);
      assert(binding, 'binding must belong to this mocked principal');
      events.push(`${revision === undefined ? 'preflight' : 'live'}:${binding.provider}`);
      const error = state.bindingErrors.get(binding.provider);
      if (error) throw new HostedConnectorError(error);
      if (revision !== undefined && revision !== binding.revision) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
      return structuredClone(binding);
    },
    getDriveBindingToken: async (_p: unknown, binding: DriveBinding) => {
      tokenCalls.push(binding.provider); events.push(`token:${binding.provider}`);
      const error = state.tokenErrors.get(binding.provider);
      if (error) throw new HostedConnectorError(error);
      return token(binding.provider);
    },
    readDriveFile: async (input: Parameters<typeof readDriveFile>[0]) => {
      events.push(`reader:${input.provider}`);
      return readDriveFile({ ...input, fetchImpl: mockFetch });
    },
    getEffectiveModelForThread: async () => 'openai/gpt-4o-mini',
    claimStrictSourceTurn: async () => {
      events.push('claim'); state.turnId = `turn-${++state.turnCounter}`; return { id: state.turnId, claimed: true as const };
    },
    createStrictReadRun: async (_p: unknown, contract: RunContract) => {
      events.push('strict:run'); runs.push(structuredClone(contract)); return 'strict-run';
    },
    setStrictReadRunState: async (_p: unknown, id: string, status: RunStatus, summary: RunSummary) => {
      assert.equal(id, 'strict-run'); events.push(`strict:${status}`); settlements.push({ status, summary: structuredClone(summary) });
    },
    createKnowledgeRun: async () => { assert.fail('Drive execution must not create a fake Notion run'); },
    setKnowledgeReadRunState: async () => { assert.fail('Drive execution must settle the multi-provider run'); },
    deleteMessagesFromPoint: async () => {
      for (const provider of sources.filter(p => p !== 'notion')) {
        assert(events.includes(`preflight:${provider}`)); assert(events.includes(`token:${provider}`));
      }
      events.push('truncate'); return 1;
    },
    addMessage: async (_user: string, _thread: string, message: Message) => {
      messages.push(structuredClone(message)); events.push(`persist:${message.role}`);
    },
    withNotionReader: async (_p: unknown, _scope: unknown, operation: (h: unknown, e: unknown) => Promise<unknown>) => {
      events.push('notion:open'); try { return await operation({}, {}); } finally { events.push('notion:close'); }
    },
    readExplicitNotionPage: async (_h: unknown, _e: unknown, id: string, assertGranted: (id: string) => Promise<void>) => {
      await assertGranted(id); events.push('notion:read');
      const body = `${quotes.notion}\n${privateTail}`;
      return { resourceId: rootId, location: `https://www.notion.so/${rootId}`, body,
        contentHash: connectorDigest(body), partial: false, linkedPages: [] };
    },
    appendConnectorEvidence: async (_p: unknown, item: Omit<SourceEvidence, 'sourceId'>) => {
      assert.equal(item.turnId, state.turnId);
      const stored = { ...structuredClone(item), sourceId: `issued-${item.turnId}-${item.provider}-${ledger.size}` };
      ledger.set(stored.sourceId, stored); events.push(`ledger:append:${item.provider}`);
      return structuredClone(stored); // Never share mutable references with the durable mock.
    },
    getConnectorEvidence: async (_p: unknown, id: string) => {
      events.push('ledger:resolve'); state.beforeLedger?.(id);
      const stored = ledger.get(id); assert(stored, 'issued IDs only'); return structuredClone(stored);
    },
    createInternalCompletion: async (options: { messages: { role: string; content: string }[] }) => {
      events.push('synthesis');
      assert(!('tools' in options)); assert(!('tool_choice' in options));
      assert.deepEqual(options.messages.map(m => m.role), ['system', 'user']);
      const supplied = JSON.parse(options.messages[1].content) as { evidence: { sourceId: string; body: string }[] };
      assert.equal(supplied.evidence.length, [...ledger.values()].filter(e => e.turnId === state.turnId).length);
      const raw = state.synthesis?.() ?? JSON.stringify({ statements: supplied.evidence.map(e => {
        const item = ledger.get(e.sourceId)!;
        assert.equal(item.turnId, state.turnId); assert.equal(e.body, item.excerpt);
        return { sourceId: e.sourceId, quote: quotes[item.provider], explanation: invented };
      }) });
      state.afterSynthesis?.(); return raw;
    },
  } as unknown as StrictChatServices;
  const body: Record<string, unknown> = { threadId: 'thread', message: 'What are the approved facts?', sourcePolicy: structuredClone(initial.policy),
    sourcePolicyRevision: 3, submissionId: '12345678-1234-1234-1234-123456789012', mode: 'normal', webSearchEnabled: false };
  const request = new NextRequest('https://app.example.test/api/chat/stream', { method: 'POST' });
  return { services, body, request, state, events, messages, ledger, bindings, requests, runs, settlements, tokenCalls };
}
type Harness = ReturnType<typeof setup>;

async function invoke(h: Harness, streaming: boolean) {
  const response = await strictChatGate(h.request, h.body, streaming, h.services);
  assert(response, 'Selected execution cannot fall through to a fact-producing generic route');
  const raw = await response.text();
  const streamEvents = streaming && response.status === 200
    ? raw.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))) : [];
  const data = streamEvents.length ? undefined : JSON.parse(raw);
  const content = streaming ? streamEvents.find(e => e.type === 'chunk')?.content : data?.message?.content;
  const sources: Source[] = streaming ? streamEvents.find(e => e.type === 'sources')?.data ?? [] : data?.message?.sources ?? [];
  return { response, raw, streamEvents, data, content, sources };
}
function assertRefused(h: Harness, result: Awaited<ReturnType<typeof invoke>>, code: string) {
  assert(result.raw.includes(code), `expected ${code}, received ${result.raw}`);
  assert.equal(h.messages.filter(m => m.role === 'assistant').length, 0);
  assert(!result.streamEvents.some(e => ['sources', 'chunk', 'done'].includes(e.type)));
  assert.equal(result.content, undefined);
  assert.equal(h.settlements.at(-1)?.status, 'failed');
}
function assertPublicSafe(h: Harness, result: Awaited<ReturnType<typeof invoke>>) {
  const publicData = JSON.stringify({ wire: result.raw, assistant: h.messages.filter(m => m.role === 'assistant') });
  for (const secret of ['accountFingerprint', 'PRIVATE_', '"scope"', '"excerpt"', privateTail, invented, 'SECRET_SIGNED_URL']) {
    assert(!publicData.includes(secret), `private field or unchecked prose escaped: ${secret}`);
  }
  for (const source of result.sources) {
    assert(source.evidence); assert(!('scope' in source.evidence)); assert(!('excerpt' in source.evidence));
    assert.equal(source.retrievalMethod, 'connector');
  }
}

for (const streaming of [false, true]) {
  const mode = streaming ? 'SSE' : 'JSON';
  for (const providers of [['google_drive'], ['onedrive'], ['google_drive', 'onedrive'], ['notion', 'google_drive', 'onedrive']] as ConnectorSource[][]) {
    test(`strict Drive ${mode}: real mocked readers and current-turn citations for ${providers.join('+')}`, async t => {
      const h = setup(t, providers);
      h.body.truncateFromMessageId = 'old-message';
      const result = await invoke(h, streaming);
      assert.equal(result.response.status, 200);
      assert.deepEqual(result.sources.map(s => s.evidence!.provider), providers);
      assert.equal(h.runs.length, 1);
      assert.deepEqual(Object.keys(h.runs[0].bindings).sort(), [...providers].sort());
      assert.equal(h.runs[0].turnId, h.state.turnId);
      assert.equal(h.runs[0].budgets.mutations, 0);
      assert.deepEqual(h.settlements.map(s => s.status), ['active', 'succeeded']);
      assert.deepEqual(h.settlements.at(-1)?.summary, { bodyReads: providers.length, failedReads: 0 });
      for (const provider of providers) {
        assert(result.content.includes(quotes[provider]));
        if (provider !== 'notion') {
          assert(h.events.indexOf(`token:${provider}`) < h.events.indexOf('truncate'));
          assert.deepEqual(h.requests.filter(r => r.provider === provider).map(r => r.phase), ['metadata', 'content']);
          assert.equal(h.tokenCalls.filter(p => p === provider).length, 2, 'preflight and just-in-time token resolution');
          const evidence = [...h.ledger.values()].find(e => e.provider === provider)!;
          assert('kind' in evidence.scope); assert.equal(evidence.scope.kind, 'drive');
          assert.equal(evidence.contentHash, connectorDigest(evidence.excerpt));
        }
      }
      assert(h.events.indexOf('truncate') < h.events.indexOf('persist:user'));
      assert(h.events.indexOf('persist:user') < h.events.findIndex(e => e.startsWith('fetch:')));
      assert(h.events.lastIndexOf('ledger:resolve') < h.events.indexOf('persist:assistant'));
      assertPublicSafe(h, result);
      if (streaming) {
        assert.equal(result.streamEvents[0].type, 'user_message_saved');
        assert.deepEqual(result.streamEvents.slice(-3).map(e => e.type), ['sources', 'chunk', 'done']);
        assert.equal(result.streamEvents.filter(e => e.type === 'chunk').length, 1, 'no unvalidated incremental model chunks');
        assert.equal(result.content, h.messages.find(m => m.role === 'assistant')!.content);
      }
    });
  }

  for (const failedProvider of ['google_drive', 'onedrive'] as const) {
    for (const failure of ['unsupported', 'unreadable', 'empty', 'unsafe-error'] as const) {
      test(`strict Drive ${mode}: ${failedProvider} ${failure} retains other evidence and explicit coverage only`, async t => {
        const h = setup(t);
        h.state.failures.set(failedProvider, failure);
        const result = await invoke(h, streaming);
        const other = failedProvider === 'google_drive' ? 'onedrive' : 'google_drive';
        const reason = failure === 'unsupported' ? 'DRIVE_UNSUPPORTED_MIME' : failure === 'empty' ? 'DRIVE_BODY_UNAVAILABLE' : 'DRIVE_PROVIDER_READ_FAILED';
        assert.equal(result.response.status, 200);
        assert.deepEqual(result.sources.map(s => s.evidence!.provider), [other]);
        assert(result.content.includes(quotes[other])); assert(!result.content.includes(quotes[failedProvider]));
        assert.match(result.content, new RegExp(`0 approved resource\\(s\\) read, 1 failed \\(${reason}\\)`));
        assert.equal(h.events.filter(e => e === 'synthesis').length, 1);
        assert.deepEqual(h.settlements.at(-1)?.summary, { bodyReads: 1, failedReads: 1 });
        if (failure === 'unsupported') assert.equal(h.requests.filter(r => r.provider === failedProvider).length, 1);
        assertPublicSafe(h, result);
      });
    }
  }

  test(`strict Drive ${mode}: zero readable bodies never invokes synthesis or falls back`, async t => {
    const h = setup(t);
    h.state.failures.set('google_drive', 'unsupported'); h.state.failures.set('onedrive', 'empty');
    const result = await invoke(h, streaming);
    assert.match(result.content, /could not retrieve body evidence/);
    assert.match(result.content, /No answer was generated from other sources/);
    assert(result.content.includes('DRIVE_UNSUPPORTED_MIME')); assert(result.content.includes('DRIVE_BODY_UNAVAILABLE'));
    assert.deepEqual(result.sources, []); assert.equal(h.ledger.size, 0); assert(!h.events.includes('synthesis'));
    assert.deepEqual(h.settlements.at(-1)?.summary, { bodyReads: 0, failedReads: 2 });
    assertPublicSafe(h, result);
  });

  for (const when of ['midread', 'after-synthesis'] as const) {
    for (const mutation of ['revoked', 'rotated', 'fingerprint', 'revision', 'policy', 'providerBindings', 'category'] as const) {
      test(`strict Drive ${mode}: ${mutation} ${when} refuses the entire buffered answer`, async t => {
        const h = setup(t, ['notion', 'google_drive', 'onedrive']);
        const code = { revoked: 'DRIVE_ACCOUNT_DISCONNECTED', rotated: 'BINDING_REVISION_CHANGED', fingerprint: 'BINDING_SCOPE_CHANGED',
          revision: 'SOURCE_POLICY_STALE', policy: 'SOURCE_POLICY_STALE', providerBindings: 'SOURCE_POLICY_STALE', category: 'THREAD_CATEGORY_MISMATCH' }[mutation];
        const mutate = () => {
          if (mutation === 'revoked') h.state.bindingErrors.set('onedrive', code);
          if (mutation === 'rotated') h.bindings.get('onedrive')!.revision++;
          if (mutation === 'fingerprint') h.bindings.get('onedrive')!.accountFingerprint = 'PRIVATE_ROTATED_FINGERPRINT';
          if (mutation === 'revision') h.state.snapshot.revision++;
          if (mutation === 'policy') h.state.snapshot.policy = { version: 1, mode: 'auto', webEnabled: false };
          if (mutation === 'providerBindings') h.state.snapshot.providerBindings.onedrive = 'replacement-binding';
          if (mutation === 'category') h.state.categories = [];
        };
        if (when === 'midread') h.state.afterNetwork = (_provider, phase) => { if (phase === 'content') mutate(); };
        else h.state.afterSynthesis = mutate;
        const result = await invoke(h, streaming);
        assertRefused(h, result, code);
        assert.equal(h.events.includes('synthesis'), when === 'after-synthesis');
        if (when === 'midread') assert(!h.requests.some(r => r.provider === 'onedrive'), 'revoked second provider must never be read');
      });
    }
  }

  for (const mutation of ['wrong-turn', 'content', 'scope'] as const) {
    test(`strict Drive ${mode}: durable ledger ${mutation} tampering refuses final output`, async t => {
      const h = setup(t);
      h.state.beforeLedger = id => {
        const stored = structuredClone(h.ledger.get(id)!);
        if (mutation === 'wrong-turn') stored.turnId = 'other-turn';
        if (mutation === 'content') stored.excerpt = 'A different ledger body that was never approved.';
        if (mutation === 'scope') stored.scope = { ...stored.scope, organizationId: 999 };
        h.ledger.set(id, stored);
      };
      assertRefused(h, await invoke(h, streaming), 'EVIDENCE_SCOPE_CHANGED');
      assert(h.events.includes('synthesis'));
    });
  }

  for (const fabrication of ['source-id', 'quote'] as const) {
    test(`strict Drive ${mode}: fabricated synthesis ${fabrication} cannot become public facts`, async t => {
      const h = setup(t);
      h.state.synthesis = () => JSON.stringify({ statements: [{ sourceId: fabrication === 'source-id' ? 'unissued-source' : [...h.ledger.keys()][0],
        quote: fabrication === 'quote' ? invented : quotes.google_drive, explanation: invented }] });
      const result = await invoke(h, streaming);
      assert.match(result.content, /cannot answer from the selected sources/);
      assert.deepEqual(result.sources, []); assertPublicSafe(h, result);
    });
  }
}

test('strict Drive: Google native document uses text export, never media or search', async t => {
  const h = setup(t, ['google_drive']); h.state.googleDoc = true;
  const result = await invoke(h, false);
  assert.equal(result.response.status, 200);
  assert.deepEqual(h.requests.map(r => r.url), [metadataRoutes.google_drive, `${googleBase}/export?mimeType=text%2Fplain`]);
});

for (const failure of ['disconnected', 'fingerprint', 'refresh'] as const) {
  test(`strict Drive: second provider ${failure} fails all-provider preflight before any reads, claim or edit truncation`, async t => {
    const h = setup(t);
    h.body.truncateFromMessageId = 'old-message';
    const code = { disconnected: 'DRIVE_ACCOUNT_DISCONNECTED', fingerprint: 'DRIVE_REBIND_REQUIRED', refresh: 'DRIVE_REFRESH_FAILED' }[failure];
    if (failure === 'refresh') h.state.tokenErrors.set('onedrive', code);
    else h.state.bindingErrors.set('onedrive', code);
    const result = await invoke(h, false);
    assert(result.response.status >= 400); assert(result.raw.includes(code));
    assert.equal(h.requests.length, 0); assert.equal(h.messages.length, 0); assert.equal(h.runs.length, 0);
    assert(!h.events.includes('claim')); assert(!h.events.includes('truncate')); assert(!h.events.some(e => e.startsWith('reader:')));
    assert(h.tokenCalls.includes('google_drive'), 'first provider was preflighted before the second failed');
  });
}

for (const operation of ['edit', 'regen'] as const) {
  test(`strict Drive: stale revision on ${operation} cannot truncate history or read providers`, async t => {
    const h = setup(t);
    h.body.sourcePolicyRevision = 2; h.body.truncateFromMessageId = `${operation}-anchor`;
    if (operation === 'regen') h.body.regenerate = true;
    const result = await invoke(h, false);
    assert.equal(result.response.status, 409); assert(result.raw.includes('SOURCE_POLICY_STALE'));
    assert.deepEqual(h.events, []); assert.deepEqual(h.requests, []); assert.deepEqual(h.messages, []);
  });
}

test('strict Drive: successive turns retain a durable ledger but cannot cite earlier-turn evidence', async t => {
  const h = setup(t);
  const first = await invoke(h, false);
  assert.equal(first.sources.length, 2);
  const old = [...h.ledger.values()][0];
  h.body.submissionId = '22345678-1234-1234-1234-123456789012';
  h.state.synthesis = () => JSON.stringify({ statements: [{ sourceId: old.sourceId, quote: quotes[old.provider] }] });
  const second = await invoke(h, false);
  assert.equal(h.ledger.size, 4, 'ledger must not be cleared to simulate a fresh turn');
  assert.match(second.content, /cannot answer from the selected sources/);
  assert.deepEqual(second.sources, []);
});

test('strict Drive: feature flags are enabled by the harness and disabled authority rejects before effects', async t => {
  const h = setup(t);
  for (const flag of ['HOSTED_KB_ENABLED', 'CONNECTOR_AUTHORITY_ENABLED', 'MCP_ENABLED'] as const) {
    assert.equal(process.env[flag], 'true');
    process.env[flag] = 'false';
    const result = await invoke(h, false);
    assert.equal(result.response.status, 503); assert(result.raw.includes('AUTHORITY_DISABLED'));
    assert.deepEqual(h.events, []); assert.equal(h.requests.length, 0);
    process.env[flag] = 'true';
  }
});

for (const provider of ['google_drive', 'onedrive'] as const) {
  for (const mutation of ['revoked', 'rotated'] as const) {
    test(`strict Drive: ${provider} ${mutation} after metadata cannot fetch the body`, async t => {
      const h = setup(t, [provider]);
      const code = mutation === 'revoked' ? 'DRIVE_ACCOUNT_DISCONNECTED' : 'BINDING_REVISION_CHANGED';
      h.state.afterNetwork = (_provider, phase) => {
        if (phase !== 'metadata') return;
        if (mutation === 'revoked') h.state.bindingErrors.set(provider, code);
        else h.bindings.get(provider)!.revision++;
      };
      assertRefused(h, await invoke(h, false), code);
      assert.deepEqual(h.requests.map(r => r.phase), ['metadata']);
      assert.equal(h.ledger.size, 0);
    });
  }
}

test('strict Drive SSE: a pending synthesis releases progress only, then one validated persisted answer', async t => {
  const h = setup(t);
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const original = h.services.createInternalCompletion;
  h.services.createInternalCompletion = async options => {
    const answer = await original(options);
    entered(); await blocked; return answer;
  };
  const response = await strictChatGate(h.request, h.body, true, h.services);
  assert(response?.body);
  let raw = '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const consuming = (async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      raw += decoder.decode(chunk.value, { stream: true });
    }
    raw += decoder.decode();
  })();
  try {
    await started;
    assert(!raw.includes('"type":"chunk"')); assert(!raw.includes('"type":"sources"'));
    assert(!raw.includes(quotes.google_drive)); assert(!raw.includes(quotes.onedrive));
    assert.deepEqual(h.messages.map(m => m.role), ['user']);
  } finally { release(); }
  await consuming;
  const events = raw.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.deepEqual(events.slice(-3).map(e => e.type), ['sources', 'chunk', 'done']);
  assert.equal(events.filter(e => e.type === 'chunk').length, 1);
  assert.equal(events.find(e => e.type === 'chunk').content, h.messages.find(m => m.role === 'assistant')!.content);
  assert(!raw.includes(invented)); assert(!raw.includes(privateTail));
});

// These are security regressions, not characterization tests: the implementation must refuse.
// Keep them executable so the parent implementation cannot hide a late authority-check gap.
for (const streaming of [false, true]) {
  for (const boundary of ['assistant-persistence', 'run-settlement'] as const) {
    test(`strict Drive ${streaming ? 'SSE' : 'JSON'}: revocation during ${boundary} must fence final buffer release`, async t => {
      const h = setup(t);
      if (boundary === 'assistant-persistence') {
        const original = h.services.addMessage;
        h.services.addMessage = async (...args) => {
          await original(...args);
          if (args[2].role === 'assistant') h.state.bindingErrors.set('onedrive', 'DRIVE_ACCOUNT_DISCONNECTED');
        };
      } else {
        const original = h.services.setStrictReadRunState;
        h.services.setStrictReadRunState = async (...args) => {
          await original(...args);
          if (args[2] === 'succeeded') h.state.bindingErrors.set('onedrive', 'DRIVE_ACCOUNT_DISCONNECTED');
        };
      }
      const result = await invoke(h, streaming);
      assert.equal(result.content, undefined, 'authority changed during awaited persistence/settlement, but the verified buffer escaped');
      assert(!result.streamEvents.some(e => ['sources', 'chunk', 'done'].includes(e.type)));
      assert(result.raw.includes('DRIVE_ACCOUNT_DISCONNECTED'));
    });
  }
}

for (const operation of ['edit', 'regen'] as const) {
  test(`strict Drive: policy revision changing after run activation cannot truncate ${operation} history`, async t => {
    const h = setup(t);
    h.body.truncateFromMessageId = `${operation}-anchor`;
    if (operation === 'regen') h.body.regenerate = true;
    const original = h.services.setStrictReadRunState;
    h.services.setStrictReadRunState = async (...args) => {
      await original(...args);
      if (args[2] === 'active') h.state.snapshot.revision++;
    };
    const result = await invoke(h, false);
    assert(result.raw.includes('SOURCE_POLICY_STALE'));
    assert(!h.events.includes('truncate'), 'stale run destroyed history before rechecking the saved policy revision');
    assert.equal(h.messages.length, 0);
    assert.equal(h.requests.length, 0);
  });
}
