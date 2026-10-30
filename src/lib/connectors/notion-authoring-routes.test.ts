import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/knowledge/notion/draft-tasks/route';
import { GET, PUT } from '@/app/api/knowledge/notion/write-grant/route';

test('actual draft/grant routes enforce user surface, exact origin, session and storage before auth/DB/provider work', async () => {
  const env = { ...process.env };
  Object.assign(process.env, { HOSTED_KB_ENABLED: 'true', MCP_ENABLED: 'true', NOTION_TASK_WRITES_ENABLED: 'true', DATABASE_PROVIDER: 'postgres', NEXTAUTH_URL: 'https://app.example.test' });
  try {
    for (const [handler, method, path] of [[POST, 'POST', 'draft-tasks'], [PUT, 'PUT', 'write-grant'], [GET, 'GET', 'write-grant']] as const) {
      for (const header of ['x-agent-bot-api-key', 'x-workspace-slug']) {
        const request = new NextRequest(`https://app.example.test/api/knowledge/notion/${path}`, { method, headers: { [header]: '' } });
        const response = await handler(request); assert.equal(response.status, 403); assert.equal((await response.json()).code, 'USER_SURFACE_REQUIRED');
      }
      if (method !== 'GET') {
        const response = await handler(new NextRequest(`https://app.example.test/api/knowledge/notion/${path}`, { method, headers: { origin: 'https://evil.example.test' } }));
        assert.equal(response.status, 403); assert.equal((await response.json()).code, 'CSRF_REJECTED');
      }
      const noSession = await handler(new NextRequest(`https://app.example.test/api/knowledge/notion/${path}`, { method, headers: { origin: 'https://app.example.test' } }));
      assert.equal(noSession.status, 401); assert.equal((await noSession.json()).code, 'SESSION_REQUIRED');
      assert.equal(noSession.headers.get('cache-control'), 'private, no-store'); assert.equal(noSession.headers.get('referrer-policy'), 'no-referrer');
    }
    process.env.DATABASE_PROVIDER = 'sqlite';
    const response = await POST(new NextRequest('https://app.example.test/api/knowledge/notion/draft-tasks', { method: 'POST' }));
    assert.equal(response.status, 503); assert.equal((await response.json()).code, 'POSTGRES_REQUIRED');
  } finally { process.env = env; }
});
