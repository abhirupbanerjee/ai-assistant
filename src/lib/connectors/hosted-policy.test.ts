import test from 'node:test';
import assert from 'node:assert/strict';
import { connectorDigest, hostedCallbackUrl, hostedCapabilities, officialNotionUrl,
  openConnectorSecret, requireHostedStorage, sealConnectorSecret, validateSourcePolicy } from './hosted-policy';
import { readHostedBody } from './hosted-http';

test('hosted flags default off and intersect the unchanged MCP master gate', () => {
  const env = { ...process.env };
  try {
    delete process.env.HOSTED_KB_ENABLED;
    assert.equal(hostedCapabilities().hosted, false);
    process.env.HOSTED_KB_ENABLED = 'true';
    process.env.CONNECTOR_AUTHORITY_ENABLED = 'true';
    process.env.NOTION_TASK_WRITES_ENABLED = 'false';
    delete process.env.MCP_ENABLED;
    assert.deepEqual(hostedCapabilities(), { hosted: true, authoritativeReads: true, taskWrites: false });
    process.env.DATABASE_PROVIDER = 'sqlite';
    assert.throws(requireHostedStorage, /POSTGRES_REQUIRED/);
    process.env.MCP_ENABLED = 'false';
    assert.deepEqual(hostedCapabilities(), { hosted: false, authoritativeReads: false, taskWrites: false });
  } finally { process.env = env; }
});
test('connector digest sorts object keys but preserves case, arrays, tenant and category', () => {
  assert.equal(connectorDigest({ b: 2, a: 1 }), connectorDigest({ a: 1, b: 2 }));
  assert.notEqual(connectorDigest({ q: 'ABC' }), connectorDigest({ q: 'abc' }));
  assert.notEqual(connectorDigest([1, 2]), connectorDigest([2, 1]));
  for (const field of ['userId', 'organizationId', 'categoryId', 'generation', 'grantRevision']) {
    assert.notEqual(connectorDigest({ [field]: 1 }), connectorDigest({ [field]: 2 }));
  }
  assert.throws(() => connectorDigest({ omitted: undefined }), /NON_JSON/);
});
test('strict encryption rejects missing keys, plaintext, corrupt ciphertext and swapped context', () => {
  const env = { ...process.env };
  try {
    delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
    assert.throws(() => sealConnectorSecret('token', 'one'), /ENCRYPTION_REQUIRED/);
    process.env.DATA_SOURCE_ENCRYPTION_KEY = 'z'.repeat(64);
    assert.throws(() => sealConnectorSecret('token', 'one'), /ENCRYPTION_REQUIRED/);
    process.env.DATA_SOURCE_ENCRYPTION_KEY = 'ab'.repeat(32);
    const value = sealConnectorSecret({ access_token: 'secret' }, 'one');
    assert(!value.includes('secret'));
    assert.deepEqual(openConnectorSecret(value, 'one'), { access_token: 'secret' });
    assert.throws(() => openConnectorSecret(value, 'two'), /RECONNECT/);
    assert.throws(() => openConnectorSecret('plaintext', 'one'), /RECONNECT/);
    assert.throws(() => openConnectorSecret(value.replace('v1.', 'v2.'), 'one'), /RECONNECT/);
  } finally { process.env = env; }
});
test('official URL and fixed app callback reject SSRF and redirect tricks', () => {
  for (const url of ['http://mcp.notion.com/token', 'https://mcp.notion.com.evil.test/token', 'https://127.0.0.1/',
    'https://user@mcp.notion.com/token', 'https://mcp.notion.com:444/token', 'https://mcp.notion.com/token#secret']) {
    assert.throws(() => officialNotionUrl(url));
  }
  const env = { ...process.env };
  try {
    process.env.NEXTAUTH_URL = 'https://app.example.test';
    assert.equal(hostedCallbackUrl(), 'https://app.example.test/api/connectors/notion-mcp/callback');
    process.env.NEXTAUTH_URL = 'https://app.example.test/evil';
    assert.throws(hostedCallbackUrl, /INVALID_APP_ORIGIN/);
  } finally { process.env = env; }
});
test('selected source policy never permits empty selection, web, duplicates or unknown products', () => {
  validateSourcePolicy({ version: 1, mode: 'selected', sources: ['notion'], webEnabled: false });
  assert.throws(() => validateSourcePolicy({ version: 1, mode: 'selected', sources: [], webEnabled: false }));
  assert.throws(() => validateSourcePolicy({ version: 1, mode: 'selected', sources: ['notion', 'notion'], webEnabled: false }));
  assert.throws(() => validateSourcePolicy(null), /INVALID_SOURCE_POLICY/);
  assert.throws(() => validateSourcePolicy({ version: 1, mode: 'selected', webEnabled: false }), /INVALID_SOURCE_POLICY/);
});
test('chunked bodies are bounded before JSON parsing', async () => {
  const body = new Response('x'.repeat(100)).body;
  await assert.rejects(readHostedBody(body, 10), /BODY_TOO_LARGE/);
});
