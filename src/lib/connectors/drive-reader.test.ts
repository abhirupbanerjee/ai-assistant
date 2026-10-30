import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import dns from 'node:dns';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { normalizeDriveResource, publicDriveIPv4, readDriveFile } from './drive-reader';

const gid = 'Abc_def-123456789';
const oid = 'b!Drive_123/01ITEM456';
const download = 'https://tenant.sharepoint.com/personal/file.txt?signature=secret';
const doc = 'application/vnd.google-apps.document';
const googleMeta = (extra = {}) => ({ id: gid, name: 'Evidence', mimeType: 'text/plain', trashed: false, size: '12', ...extra });
const oneMeta = (extra = {}) => ({ id: '01ITEM456', name: 'Evidence', file: { mimeType: 'text/plain' },
  parentReference: { driveId: 'b!Drive_123' }, size: 12, '@microsoft.graph.downloadUrl': download, ...extra });
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const text = (value = 'File evidence', type = 'text/plain', headers = {}) => new Response(value,
  { headers: { 'content-type': type, ...headers } });
const redirect = (url: string) => new Response(null, { status: 302, headers: { location: url } });

function harness(provider: 'google_drive' | 'onedrive', responses: Array<Response | (() => Promise<Response>)>,
  fence: () => Promise<void> = async () => {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let checks = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    const next = responses.shift();
    assert.ok(next, 'Unexpected network request');
    return typeof next === 'function' ? next() : next;
  };
  return { calls, get checks() { return checks; }, run: () => readDriveFile({ provider,
    resourceId: provider === 'google_drive' ? gid : oid, accessToken: 'mock-token', fetchImpl,
    assertCurrent: async () => { checks++; await fence(); } }) };
}

test('normalizes only exact provider IDs and unambiguous official URLs', () => {
  assert.equal(normalizeDriveResource('google_drive', gid), gid);
  assert.equal(normalizeDriveResource('google_drive', `https://drive.google.com/file/d/${gid}/view`), gid);
  assert.equal(normalizeDriveResource('google_drive', `https://docs.google.com/document/d/${gid}/edit`), gid);
  assert.equal(normalizeDriveResource('onedrive', oid), oid);
  assert.equal(normalizeDriveResource('onedrive', `https://graph.microsoft.com/v1.0/drives/b!Drive_123/items/01ITEM456`), oid);
});

test('rejects malformed IDs, ambiguous share links, credentials and hostile URLs', () => {
  for (const provider of ['google_drive', 'onedrive'] as const) {
    for (const id of ['', ' x ', '../file', 'a/b/c', 'short', 'a%2Fb', 'x\\y', 'https://1drv.ms/u/s!share',
      'https://onedrive.live.com/?id=item&cid=drive', 'https://tenant.sharepoint.com/:w:/s/share',
      'https://127.0.0.1/file', 'https://drive.google.com.evil.test/file/d/Abcdef123456/view',
      `https://user:pass@drive.google.com/file/d/${gid}/view`, `http://drive.google.com/file/d/${gid}/view`,
      `https://drive.google.com:444/file/d/${gid}/view`, `https://drive.google.com/file/d/${gid}/view#x`,
      `https://drive.google.com/file/d/${gid}/view?usp=sharing`, `https://drive.google.com/a/../file/d/${gid}/view`,
      'https://graph.microsoft.com/v1.0/me/drive/items/item', 'https://graph.microsoft.com/v1.0/shares/share/driveItem']) {
      assert.throws(() => normalizeDriveResource(provider, id), /DRIVE_INVALID/);
    }
  }
  assert.throws(() => normalizeDriveResource('onedrive', 'drive!/item'), /DRIVE_INVALID/);
});

test('Google exact metadata + plain media with authorization fences', async () => {
  const h = harness('google_drive', [json(googleMeta()), text()]);
  assert.deepEqual(await h.run(), { title: 'Evidence', url: `https://drive.google.com/file/d/${gid}/view`,
    text: 'File evidence', mimeType: 'text/plain' });
  assert.equal(h.calls[0].url, `https://www.googleapis.com/drive/v3/files/${gid}?fields=id,name,mimeType,modifiedTime,webViewLink,trashed,size`);
  assert.equal(h.calls[1].url, `https://www.googleapis.com/drive/v3/files/${gid}?alt=media`);
  assert.equal(h.checks, 5);
  for (const { init } of h.calls) {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer mock-token');
    assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store');
  }
});

test('Google Docs exports text/plain; markdown remains markdown', async () => {
  const docs = harness('google_drive', [json(googleMeta({ mimeType: doc, size: undefined })), text()]);
  assert.equal((await docs.run()).mimeType, 'text/plain');
  assert.ok(docs.calls[1].url.endsWith('/export?mimeType=text%2Fplain'));
  const markdown = harness('google_drive', [json(googleMeta({ mimeType: 'text/markdown' })), text('# Evidence', 'text/markdown; charset=utf-8')]);
  assert.equal((await markdown.run()).text, '# Evidence');
});

test('OneDrive exact item metadata and content; canonical citation does not trust webUrl', async () => {
  const h = harness('onedrive', [json(oneMeta({ webUrl: 'https://evil.test/' })), text()]);
  const result = await h.run();
  assert.equal(result.url, 'https://graph.microsoft.com/v1.0/drives/b!Drive_123/items/01ITEM456');
  assert.equal(h.calls[1].url, download);
  assert.equal(new Headers(h.calls[1].init.headers).get('authorization'), null);
});

test('OneDrive trusted metadata storage redirects never receive bearer tokens', async () => {
  const second = 'https://public.files.1drv.com/file?signature=another';
  const h = harness('onedrive', [json(oneMeta()), redirect(second), text()]);
  await h.run();
  assert.equal(h.checks, 7);
  for (const call of h.calls.slice(1)) assert.equal(new Headers(call.init.headers).get('authorization'), null);
});

test('rejects unsafe, unbound and excessive storage redirects before dispatch', async () => {
  const unsafe = ['http://tenant.sharepoint.com/file', 'https://127.0.0.1/file', 'https://[::1]/file',
    'https://169.254.169.254/latest', 'https://tenant.sharepoint.com.evil.test/file', 'https://evil.test/file',
    'https://user:pass@tenant.sharepoint.com/file', 'https://tenant.sharepoint.com:444/file',
    'https://graph.microsoft.com/v1.0/me', 'https://files.1drv.com.evil.test/file'];
  for (const target of unsafe) {
    const h = harness('onedrive', [json(oneMeta({ '@microsoft.graph.downloadUrl': target })), redirect(target)]);
    await assert.rejects(h.run(), /DRIVE_(UNSAFE_DOWNLOAD_URL|INVALID_URL)/);
    assert.equal(h.calls.length, 1);
  }
  const unbound = harness('onedrive', [json(oneMeta()), redirect('https://evil.test/file')]);
  await assert.rejects(unbound.run(), /DRIVE_UNSAFE_DOWNLOAD_URL/);
  const missing = harness('onedrive', [json(oneMeta({ '@microsoft.graph.downloadUrl': undefined })), redirect(download)]);
  await assert.rejects(missing.run(), /DRIVE_UNSAFE_DOWNLOAD_URL/);
  const chain = harness('onedrive', [json(oneMeta()), redirect(download), redirect(download), redirect(download), redirect(download)]);
  await assert.rejects(chain.run(), /DRIVE_TOO_MANY_REDIRECTS/);
  assert.equal(chain.calls.length, 4);
  const google = harness('google_drive', [json(googleMeta()), redirect(download)]);
  await assert.rejects(google.run(), /DRIVE_UNEXPECTED_REDIRECT/);
  assert.equal(google.calls.length, 2);
});

test('metadata identity, availability and supported MIME must match the explicit file', async () => {
  for (const extra of [{ id: 'wrong' }, { trashed: true }, { trashed: undefined }, { name: '' },
    { mimeType: 'application/vnd.google-apps.folder' }, { size: '1048577' }, { size: -1 }]) {
    const h = harness('google_drive', [json(googleMeta(extra))]);
    await assert.rejects(h.run(), /DRIVE_/); assert.equal(h.calls.length, 1);
  }
  for (const extra of [{ parentReference: { driveId: 'wrong' } }, { deleted: {} }, { folder: {} }, { remoteItem: {} }]) {
    await assert.rejects(harness('onedrive', [json(oneMeta(extra))]).run(), /DRIVE_/);
  }
});

test('PDF/DOCX and other extraction formats explicitly unsupported without invoking extractors', async () => {
  for (const type of ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/html', 'application/octet-stream', 'application/vnd.google-apps.spreadsheet']) {
    for (const provider of ['google_drive', 'onedrive'] as const) {
      const h = harness(provider, [json(provider === 'google_drive' ? googleMeta({ mimeType: type }) : oneMeta({ file: { mimeType: type } }))]);
      await assert.rejects(h.run(), /DRIVE_UNSUPPORTED_MIME/); assert.equal(h.calls.length, 1);
    }
  }
});

test('stream bounds apply to chunked bodies and advertised lengths, cancelling readers', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(600_000).fill(65)); },
    cancel() { cancelled = true; },
  });
  const h = harness('google_drive', [json(googleMeta()), new Response(body, { headers: { 'content-type': 'text/plain' } })]);
  await assert.rejects(h.run(), /DRIVE_BODY_TOO_LARGE/); assert.ok(cancelled);
  await assert.rejects(harness('google_drive', [json(googleMeta()), text('small', 'text/plain', { 'content-length': '1048577' })]).run(), /DRIVE_BODY_TOO_LARGE/);
  await assert.rejects(harness('google_drive', [json({ padding: 'x'.repeat(65_536) })]).run(), /DRIVE_BODY_TOO_LARGE/);
});

test('MIME, UTF-8, binary magic, HTML and empty evidence fail closed', async () => {
  for (const response of [text('%PDF-1.7'), text('PK\x03\x04archive'), text('\x7fELF'), text('\0binary'),
    text('<!DOCTYPE html><html>login</html>'), text('  '), text('html', 'text/html'),
    text('markdown', 'text/markdown'), text('bad', 'text/plain; charset=iso-8859-1'),
    text('compressed', 'text/plain', { 'content-encoding': 'gzip' }),
    new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'content-type': 'text/plain' } })]) {
    await assert.rejects(harness('google_drive', [json(googleMeta()), response]).run(), /DRIVE_/);
  }
  await assert.rejects(harness('google_drive', [text('{}')]).run(), /DRIVE_UNSUPPORTED_MIME/);
  await assert.rejects(harness('google_drive', [new Response('{', { headers: { 'content-type': 'application/json' } })]).run(), /DRIVE_INVALID_METADATA/);
});

test('fences prevent reads and result release, including provider failures', async () => {
  let checks = 0;
  const denied = harness('google_drive', [], async () => { throw new Error('revoked'); });
  await assert.rejects(denied.run(), /revoked/); assert.equal(denied.calls.length, 0);
  const revoked = harness('google_drive', [json(googleMeta()), text()], async () => {
    if (++checks === 4) throw new Error('revoked');
  });
  await assert.rejects(revoked.run(), /revoked/);
  const error = harness('google_drive', [async () => { throw new Error('secret URL and mock-token'); }]);
  await assert.rejects(error.run(), /^Error: DRIVE_PROVIDER_READ_FAILED$/);
  assert.equal(error.checks, 2);
});

test('request deadline works even when mocked fetch ignores abort', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const h = harness('google_drive', [() => new Promise(() => {})]);
  const promise = h.run();
  const rejected = assert.rejects(promise, /DRIVE_READ_TIMEOUT/);
  await Promise.resolve(); await Promise.resolve();
  context.mock.timers.tick(10_001);
  await rejected;
  assert.equal(h.checks, 2);
  assert.equal(h.calls[0].init.signal?.aborted, true);
  context.mock.timers.reset();
});

test('streaming deadline cancels a stalled response body', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const h = harness('google_drive', [json(googleMeta()), new Response(body, { headers: { 'content-type': 'text/plain' } })]);
  const rejected = assert.rejects(h.run(), /DRIVE_READ_TIMEOUT/);
  // Let metadata parse and body reader acquisition finish, without advancing mock time.
  for (let i = 0; i < 50; i++) await Promise.resolve();
  assert.equal(h.calls.length, 2);
  context.mock.timers.tick(10_001);
  await rejected;
  assert.ok(cancelled);
  assert.equal(h.checks, 4);
  context.mock.timers.reset();
});

test('total deadline is shared across metadata, content and storage redirects', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const delayed = (response: Response) => () => new Promise<Response>(resolve => setTimeout(() => resolve(response), 9_000));
  const h = harness('onedrive', [delayed(json(oneMeta())), delayed(redirect(download)), delayed(redirect(download)),
    () => new Promise(() => {})]);
  const rejected = assert.rejects(h.run(), /DRIVE_READ_TIMEOUT/);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 50; j++) await Promise.resolve();
    context.mock.timers.tick(9_000);
  }
  for (let j = 0; j < 50; j++) await Promise.resolve();
  assert.equal(h.calls.length, 4);
  context.mock.timers.tick(3_001);
  await rejected;
  context.mock.timers.reset();
});

test('native transport pins the validated public IPv4 address and reads a mocked HTTPS stream', async () => {
  let dnsCalls = 0;
  let pinned = 0;
  const dnsMock = mock.method(dns, 'lookup', (...args: unknown[]) => {
    dnsCalls++;
    assert.deepEqual(args[1], { all: true, family: 4 });
    const callback = args[2] as (error: null, addresses: Array<{ address: string; family: number }>) => void;
    callback(null, [{ address: '8.8.8.8', family: 4 }]);
  });
  const httpsMock = mock.method(https, 'request', (...args: unknown[]) => {
    const options = args[1] as { agent: boolean; family: number;
      lookup: (host: string, options: object, cb: (error: Error | null, address: string, family: number) => void) => void };
    const respond = args[2] as (res: PassThrough & { statusCode: number; headers: Record<string, string> }) => void;
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    assert.equal(options.agent, false);
    assert.equal(options.family, 4);
    req.end = () => options.lookup('www.googleapis.com', {}, (error, address, family) => {
      assert.equal(error, null); assert.equal(address, '8.8.8.8'); assert.equal(family, 4); pinned++;
      const metadata = pinned === 1;
      const res = Object.assign(new PassThrough(), { statusCode: 200,
        headers: { 'content-type': metadata ? 'application/json' : 'text/plain' } });
      respond(res);
      res.end(metadata ? JSON.stringify(googleMeta()) : 'File evidence');
    });
    return req;
  });
  try {
    const result = await readDriveFile({ provider: 'google_drive', resourceId: gid, accessToken: 'mock-token', assertCurrent: async () => {} });
    assert.equal(result.text, 'File evidence'); assert.equal(dnsCalls, 2); assert.equal(pinned, 2);
  } finally { dnsMock.mock.restore(); httpsMock.mock.restore(); }
});

test('native transport rejects private/reserved DNS results without opening a socket', async () => {
  // Both DNS and HTTPS are mocked: no live requests or DNS queries in this suite.
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.0.1',
    '100.64.0.1', '0.0.0.0', '198.18.0.1', '192.0.2.1', '203.0.113.1', '224.0.0.1']) {
    const dnsMock = mock.method(dns, 'lookup', (...args: unknown[]) => {
      const callback = args[2] as (error: Error | null, addresses: Array<{ address: string; family: number }>) => void;
      callback(null, [{ address: '8.8.8.8', family: 4 }, { address, family: 4 }]);
    });
    let rejectedLookup = false;
    const httpsMock = mock.method(https, 'request', (...args: unknown[]) => {
      const options = args[1] as { lookup: (host: string, options: object, cb: (e: Error | null) => void) => void };
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => options.lookup('www.googleapis.com', {}, error => {
        rejectedLookup = !!error; req.emit('error', error ?? new Error('unexpected public lookup'));
      });
      return req;
    });
    try {
      await assert.rejects(readDriveFile({ provider: 'google_drive', resourceId: gid, accessToken: 'mock-token',
        assertCurrent: async () => {} }), /DRIVE_UNSAFE_DNS/);
      assert.ok(rejectedLookup);
    } finally { dnsMock.mock.restore(); httpsMock.mock.restore(); }
  }
});

test('public IPv4 excludes precise reserved ranges, not public 192.2/16', () => {
  for (const ip of ['192.2.1.1', '192.0.3.1', '8.8.8.8']) assert.equal(publicDriveIPv4(ip), true, ip);
  for (const ip of ['192.0.0.1', '192.0.2.1', '198.18.0.1', '198.19.255.1', '198.51.100.1', '240.0.0.1']) assert.equal(publicDriveIPv4(ip), false, ip);
});
test('independently signed Graph content URL is never requested or compared', async () => {
  const signedA = download + '&token=A';
  const signedB = download + '&token=B';
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).includes('?$select=')) return json(oneMeta({ '@microsoft.graph.downloadUrl': signedA }));
    if (String(url).endsWith('/content')) return redirect(signedB);
    assert.equal(String(url), signedA);
    assert.equal(new Headers(init?.headers).get('authorization'), null);
    return text();
  };
  assert.equal((await readDriveFile({ provider: 'onedrive', resourceId: oid, accessToken: 'mock-token', fetchImpl, assertCurrent: async () => {} })).text, 'File evidence');
  assert.equal(calls.length, 2);
});
test('remaining evidence budget is a UTF-8 byte bound, rejecting rather than truncating', async () => {
  const fetchImpl: typeof fetch = async url => String(url).includes('?fields=')
    ? json(googleMeta({ size: undefined })) : text('éé');
  const input = { provider: 'google_drive' as const, resourceId: gid, accessToken: 'mock-token', fetchImpl, assertCurrent: async () => {} };
  assert.equal((await readDriveFile({ ...input, maxBytes: 4 })).text, 'éé');
  await assert.rejects(readDriveFile({ ...input, maxBytes: 3 }), /DRIVE_BODY_TOO_LARGE/);
  await assert.rejects(readDriveFile({ ...input, maxBytes: 0 }), /DRIVE_BODY_TOO_LARGE/);
});
test('OneDrive storage hop rejects private DNS and never sends its Graph bearer', async () => {
  let dnsCalls = 0;
  const dnsMock = mock.method(dns, 'lookup', (...args: unknown[]) => {
    const hostname = args[0] as string;
    const callback = args[2] as (error: Error | null, addresses: Array<{ address: string; family: number }>) => void;
    dnsCalls++;
    callback(null, [{ address: hostname === 'graph.microsoft.com' ? '8.8.8.8' : '10.0.0.1', family: 4 }]);
  });
  const httpsMock = mock.method(https, 'request', (...args: unknown[]) => {
    const url = args[0] as URL;
    const options = args[1] as { headers: Record<string, string>; lookup: (host: string, options: object, cb: (e: Error | null) => void) => void };
    const respond = args[2] as (res: PassThrough & { headers: Record<string, string>; statusCode: number }) => void;
    assert.equal(options.headers.authorization, url.hostname === 'graph.microsoft.com' ? 'Bearer mock-token' : undefined);
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => options.lookup(url.hostname, {}, error => {
      if (error) { req.emit('error', error); return; }
      assert.equal(url.hostname, 'graph.microsoft.com', 'private storage cannot open the response path');
      const res = Object.assign(new PassThrough(), { headers: { 'content-type': 'application/json' }, statusCode: 200 });
      respond(res); res.end(JSON.stringify(oneMeta()));
    });
    return req;
  });
  try {
    await assert.rejects(readDriveFile({ provider: 'onedrive', resourceId: oid, accessToken: 'mock-token', assertCurrent: async () => {} }), /DRIVE_UNSAFE_DNS/);
    assert.equal(dnsCalls, 2);
  } finally { dnsMock.mock.restore(); httpsMock.mock.restore(); }
});
