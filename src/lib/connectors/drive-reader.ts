import { lookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';

type Provider = 'google_drive' | 'onedrive';
const GOOGLE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const DRIVE_ID = /^(?:b![A-Za-z0-9_-]{1,198}|[A-Za-z0-9_-]{1,200})$/;
const ITEM_ID = /^[A-Za-z0-9_-]{1,200}$/;
const TEXT_TYPES = new Set(['text/plain', 'text/markdown']);
const META_LIMIT = 64 * 1024;
const FILE_LIMIT = 1024 * 1024;
const DOC = 'application/vnd.google-apps.document';

function fail(code: string): never { throw new Error(code); }

function secureUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { return fail('DRIVE_INVALID_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      /[\\\s\x00-\x1f\x7f]/.test(value)) fail('DRIVE_INVALID_URL');
  return url;
}

/** Exact IDs only. Share links, path-based SharePoint URLs and Graph /shares are not IDs. */
export function normalizeDriveResource(provider: Provider, input: string): string {
  if (provider !== 'google_drive' && provider !== 'onedrive') fail('DRIVE_INVALID_PROVIDER');
  if (typeof input !== 'string' || input.length > 2048 || input !== input.trim() ||
      /[%\\\s\x00-\x1f\x7f]/.test(input) || /\/(?:\.|\.\.)(?:\/|$)/.test(input)) fail('DRIVE_INVALID_RESOURCE');
  let id = input;
  if (input.startsWith('https://')) {
    const url = secureUrl(input);
    if (provider === 'google_drive') {
      const match = url.hostname === 'drive.google.com'
        ? url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)(?:\/view)?$/)
        : url.hostname === 'docs.google.com'
          ? url.pathname.match(/^\/document\/d\/([A-Za-z0-9_-]+)(?:\/edit|\/view)?$/) : null;
      if (!match || url.search) fail('DRIVE_INVALID_RESOURCE');
      id = match[1];
    } else {
      const match = url.hostname === 'graph.microsoft.com' && !url.search
        ? url.pathname.match(/^\/v1\.0\/drives\/([^/]+)\/items\/([^/]+)$/) : null;
      if (!match) fail('DRIVE_INVALID_RESOURCE');
      id = `${match[1]}/${match[2]}`;
    }
  }
  if (provider === 'google_drive') {
    if (!GOOGLE_ID.test(id)) fail('DRIVE_INVALID_RESOURCE');
  } else {
    const parts = id.split('/');
    if (parts.length !== 2 || !DRIVE_ID.test(parts[0]) || !ITEM_ID.test(parts[1])) fail('DRIVE_INVALID_RESOURCE');
  }
  return id;
}

function storageUrl(value: string): URL {
  const url = secureUrl(value);
  // Deliberately small commercial-cloud allowlist, never arbitrary Graph-supplied hosts.
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sharepoint\.com$/.test(url.hostname) &&
      !/^(?:[a-z0-9-]+\.)+files\.1drv\.com$/.test(url.hostname)) fail('DRIVE_UNSAFE_DOWNLOAD_URL');
  return url;
}

export function publicDriveIPv4(address: string): boolean {
  const n = address.split('.').map(Number);
  if (n.length !== 4 || n.some(v => !Number.isInteger(v) || v < 0 || v > 255)) return false;
  const [a, b, c] = n;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

/** Native HTTPS avoids DNS-check/fetch rebinding: the validated address is the socket lookup result.
 * IPv4 only, no proxy environment, no cookies, no redirect following, no connection reuse.
 * Injected fetchImpl is a trusted transport replacement (e.g. mocks), responsible for its own DNS.
 */
const pinnedFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  return new Promise<Response>((resolve, reject) => {
    const req = httpsRequest(url, {
      method: 'GET', agent: false, family: 4, signal: init?.signal ?? undefined,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      lookup: (hostname, _options, callback) => {
        lookup(hostname, { all: true, family: 4 }, (error, addresses) => {
          if (error || !addresses.length || addresses.some(a => !publicDriveIPv4(a.address))) {
            callback(new Error('DRIVE_UNSAFE_DNS'), '', 4);
          } else callback(null, addresses[0].address, 4);
        });
      },
    }, res => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const status = res.statusCode ?? 502;
      if ([204, 205, 304].includes(status)) {
        res.resume();
        resolve(new Response(null, { status, headers }));
      } else {
        resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }));
      }
    });
    req.on('error', reject);
    req.end();
  });
};

function cancel(body: ReadableStream<Uint8Array> | null) { void body?.cancel().catch(() => {}); }
function mime(headers: Headers): string {
  const value = headers.get('content-type') ?? '';
  if (/charset\s*=\s*(?!"?utf-8\b)[^;\s]+/i.test(value)) fail('DRIVE_UNSUPPORTED_CHARSET');
  return value.split(';')[0].trim().toLowerCase();
}
function decode(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return fail('DRIVE_INVALID_UTF8'); }
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('DRIVE_INVALID_METADATA');
  return value as Record<string, unknown>;
}

/** Pure explicit-file read: no DB, credential resolution, discovery, persistence or OCR services.
 * Limits: 64 KiB metadata, 1 MiB text, 10 s/request, 30 s total, 2 storage redirects.
 * PDF/DOCX deliberately unsupported: existing extractor can call credentialed external OCR and
 * has no bounded local-only/cancellable parsing contract. No silent truncation or empty evidence.
 */
export async function readDriveFile(input: {
  provider: 'google_drive' | 'onedrive';
  resourceId: string;
  accessToken: string;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  assertCurrent: () => Promise<void>;
}): Promise<{ title: string; url: string; text: string; mimeType: string }> {
  const id = normalizeDriveResource(input.provider, input.resourceId);
  if (typeof input.accessToken !== 'string' || !input.accessToken || input.accessToken.length > 16384 ||
      /[\s\x00-\x1f\x7f]/.test(input.accessToken)) fail('DRIVE_INVALID_TOKEN');
  const fileLimit = input.maxBytes ?? FILE_LIMIT;
  if (!Number.isSafeInteger(fileLimit) || fileLimit < 1 || fileLimit > FILE_LIMIT) fail('DRIVE_BODY_TOO_LARGE');
  const transport = input.fetchImpl ?? pinnedFetch;
  const deadline = Date.now() + 30_000;
  async function read(url: string, max: number, authenticated: boolean, metadata = false) {
    await input.assertCurrent();
    const controller = new AbortController();
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        if (reader) void reader.cancel().catch(() => {});
        reject(new Error('DRIVE_READ_TIMEOUT'));
      }, Math.max(0, Math.min(10_000, deadline - Date.now())));
    });
    const operation = async () => {
      response = await transport(url, { method: 'GET', redirect: 'manual', credentials: 'omit',
        cache: 'no-store', signal: controller.signal,
        headers: { Accept: metadata ? 'application/json' : 'text/plain, text/markdown',
          'Accept-Encoding': 'identity', ...(authenticated ? { Authorization: `Bearer ${input.accessToken}` } : {}) } });
      if (controller.signal.aborted) { cancel(response.body); fail('DRIVE_READ_TIMEOUT'); }
      if (response.redirected || (response.url && response.url !== url)) fail('DRIVE_UNEXPECTED_REDIRECT');
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        cancel(response.body);
        return { status: response.status, headers: response.headers, bytes: new Uint8Array() };
      }
      if (!response.ok) fail('DRIVE_PROVIDER_READ_FAILED');
      if (response.headers.has('content-encoding') && response.headers.get('content-encoding') !== 'identity') fail('DRIVE_UNSUPPORTED_ENCODING');
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > max)) fail('DRIVE_BODY_TOO_LARGE');
      const type = mime(response.headers);
      if (metadata ? type !== 'application/json' : !TEXT_TYPES.has(type)) fail('DRIVE_UNSUPPORTED_MIME');
      if (!response.body) fail('DRIVE_BODY_UNAVAILABLE');
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > max) fail('DRIVE_BODY_TOO_LARGE');
        chunks.push(chunk.value);
      }
      return { status: response.status, headers: response.headers, bytes: Buffer.concat(chunks, size) };
    };
    try { return await Promise.race([operation(), timeout]); }
    catch (error) {
      // Do not surface fetch errors containing signed URLs or authorization headers.
      if (error instanceof Error && /^DRIVE_[A-Z_]+$/.test(error.message)) throw error;
      fail('DRIVE_PROVIDER_READ_FAILED');
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (reader) void reader.cancel().catch(() => {});
      else if (response) cancel(response.body);
      await input.assertCurrent(); // Fence errors as well as successful responses.
    }
  }
  const google = input.provider === 'google_drive';
  const [driveId, itemId] = id.split('/');
  const base = google ? `https://www.googleapis.com/drive/v3/files/${id}`
    : `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${itemId}`;
  const metadataUrl = google ? `${base}?fields=id,name,mimeType,modifiedTime,webViewLink,trashed,size`
    : `${base}?$select=id,name,file,size,parentReference,deleted,folder,remoteItem,webUrl,@microsoft.graph.downloadUrl`;
  const metaResponse = await read(metadataUrl, META_LIMIT, true, true);
  if (metaResponse.status !== 200) fail('DRIVE_INVALID_METADATA');
  let parsed: unknown;
  try { parsed = JSON.parse(decode(metaResponse.bytes)); } catch { fail('DRIVE_INVALID_METADATA'); }
  const meta = record(parsed);
  if (meta.id !== (google ? id : itemId) || typeof meta.name !== 'string' ||
      !meta.name.trim() || meta.name.length > 1024 || /[\x00-\x1f\x7f]/.test(meta.name)) fail('DRIVE_INVALID_METADATA');
  if (google ? meta.trashed !== false : meta.deleted || meta.folder || meta.remoteItem || record(meta.parentReference).driveId !== driveId) {
    fail('DRIVE_FILE_UNAVAILABLE');
  }
  const declaredMime = google ? meta.mimeType : record(meta.file).mimeType;
  if (typeof declaredMime !== 'string' || (!TEXT_TYPES.has(declaredMime) && !(google && declaredMime === DOC))) {
    fail('DRIVE_UNSUPPORTED_MIME');
  }
  if (meta.size !== undefined && (typeof meta.size !== 'number' && typeof meta.size !== 'string' ||
      !/^\d+$/.test(String(meta.size)) || !Number.isSafeInteger(Number(meta.size)) || Number(meta.size) > fileLimit)) fail('DRIVE_BODY_TOO_LARGE');
  const expectedMime = declaredMime === DOC ? 'text/plain' : declaredMime;
  const contentUrl = google ? (declaredMime === DOC ? `${base}/export?mimeType=text%2Fplain` : `${base}?alt=media`) : null;
  let content;
  if (contentUrl) content = await read(contentUrl, fileLimit, true);
  else {
    // Authenticated metadata belongs to the exact requested drive/item. /content may
    // independently sign the same item with a different opaque token; do not compare them.
    const download = meta['@microsoft.graph.downloadUrl'];
    if (typeof download !== 'string') fail('DRIVE_UNSAFE_DOWNLOAD_URL');
    let target = storageUrl(download).href;
    for (let redirects = 0; ; redirects++) {
      content = await read(target, fileLimit, false);
      if (content.status === 200) break;
      if (redirects >= 2) fail('DRIVE_TOO_MANY_REDIRECTS');
      const location = content.headers.get('location');
      if (!location) fail('DRIVE_UNSAFE_DOWNLOAD_URL');
      target = storageUrl(new URL(location, target).href).href;
    }
  }
  if (content.status !== 200) fail('DRIVE_UNEXPECTED_REDIRECT');
  if (mime(content.headers) !== expectedMime) fail('DRIVE_MIME_MISMATCH');
  const text = decode(content.bytes);
  // Reject binary/container signatures and HTML masquerading as plain text. Content is never executed.
  if (/^(?:%PDF-|PK\x03\x04|\x7fELF|GIF8|\x89PNG)/.test(text) ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) ||
      /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<script\b)/i.test(text)) fail('DRIVE_CONTENT_MISMATCH');
  if (!text.trim()) fail('DRIVE_BODY_UNAVAILABLE');
  await input.assertCurrent();
  const url = google ? declaredMime === DOC ? `https://docs.google.com/document/d/${id}/edit`
    : `https://drive.google.com/file/d/${id}/view` : base;
  return { title: meta.name, url, text, mimeType: expectedMime };
}
