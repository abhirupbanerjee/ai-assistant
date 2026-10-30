import test from 'node:test';
import assert from 'node:assert/strict';
import { assertReadResource, assertSubmissionPolicy, assertUnsupportedSourceSurface, notionPageId,
  validateExtractiveAnswer, validateReadBinding } from './knowledge-policy';
import type { SourceEvidence } from '@/types/hosted-connectors';
import { rootId, readBinding, selectedPolicy } from './knowledge-test-fixtures';
const submission = { sourcePolicy: selectedPolicy, sourcePolicyRevision: 3, submissionId: '12345678-1234-1234-1234-123456789012', webSearchEnabled: false };

test('Notion page IDs normalize without permitting arbitrary network destinations', () => {
  assert.equal(notionPageId(`https://www.notion.so/A-root-${rootId}?pvs=4`), rootId);
  assert.equal(notionPageId('12345678-1234-1234-1234-1234567890AB'), rootId);
  for (const value of ['https://evil.test/'+rootId, 'https://www.notion.so.evil.test/'+rootId,
    'https://user:secret@notion.so/'+rootId, 'https://notion.so:8443/'+rootId, 'http://127.0.0.1/', '../'+rootId, 'not-a-page']) {
    assert.throws(() => notionPageId(value), /INVALID_NOTION_PAGE/);
  }
});
test('only explicit read resources are authorized; links/ancestors/templates do not expand grants', () => {
  validateReadBinding(readBinding);
  assertReadResource(readBinding, rootId);
  assert.throws(() => assertReadResource(readBinding, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), /RESOURCE_NOT_GRANTED/);
  assert.throws(() => validateReadBinding({ ...readBinding, templateRoots: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] }), /INVALID_READ_BINDING/);
  assert.throws(() => validateReadBinding({ ...readBinding, draftWriteResources: [rootId] }), /INVALID_READ_BINDING/);
  assert.throws(() => validateReadBinding({ ...readBinding, revision: 2 }), /INVALID_READ_BINDING/);
});
test('strict submission requires exact persisted revision, policy and submission identity', () => {
  assert.equal(assertSubmissionPolicy({ policy: selectedPolicy, revision: 3 }, submission), true);
  for (const body of [{ ...submission, sourcePolicyRevision: 2 }, { ...submission, sourcePolicy: undefined },
    { ...submission, sourcePolicy: { ...selectedPolicy, sources: [] } }, { ...submission, submissionId: undefined },
    { ...submission, sourcePolicy: { version: 1, mode: 'auto', webEnabled: true } }]) {
    assert.throws(() => assertSubmissionPolicy({ policy: selectedPolicy, revision: 3 }, body));
  }
});
test('crafted web, tool, agent, upload-comment and autonomous requests cannot pass strict policy', () => {
  for (const extra of [{ webSearchEnabled: true }, { toolHints: ['web_search'] }, { agentMention: 'agent' },
    { pipeline: [] }, { mode: 'autonomous' }, { artifactComments: [{}] }]) {
    assert.throws(() => assertSubmissionPolicy({ policy: selectedPolicy, revision: 3 }, { ...submission, ...extra }), /STRICT_CONTEXT_UNSUPPORTED/);
  }
});
test('unsupported surfaces reject Selected and malformed policies; Auto remains supported', () => {
  assertUnsupportedSourceSurface(undefined);
  assertUnsupportedSourceSurface({ version: 1, mode: 'auto', webEnabled: false });
  assert.throws(() => assertUnsupportedSourceSurface(selectedPolicy), /SOURCE_SURFACE_UNSUPPORTED/);
  assert.throws(() => assertUnsupportedSourceSurface({ ...selectedPolicy, sources: [] }), /INVALID_SOURCE_POLICY/);
});
test('answer validator requires current-turn body quotation and discards invented prose', () => {
  const evidence: SourceEvidence[] = [{ version: 1, sourceId: 'issued', turnId: 'turn', scope: readBinding.scope,
    provider: 'notion', transport: 'notion_mcp', resourceId: rootId, location: `https://www.notion.so/${rootId}`,
    fetchedAt: new Date().toISOString(), contentHash: 'a'.repeat(64), coverage: 'body', excerpt: 'The approved budget is exactly fifty dollars.' }];
  const raw = JSON.stringify({ statements: [{ sourceId: 'issued', quote: 'budget is exactly fifty dollars', explanation: 'Fabricated unrelated fact' }] });
  assert.equal(validateExtractiveAnswer(raw, evidence)[0].explanation, '');
  for (const value of [raw.replace('issued', 'invented'), raw.replace('fifty', 'sixty'), 'not JSON', '{"statements":[]}']) {
    assert.throws(() => validateExtractiveAnswer(value, evidence), /UNGROUNDED_RESPONSE/);
  }
  assert.throws(() => validateExtractiveAnswer(raw, [{ ...evidence[0], coverage: 'metadata' }]), /UNGROUNDED_RESPONSE/);
});
