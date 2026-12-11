import { SiteError } from './policy';

export async function readBoundedJson(request: Request, max = 6 * 1024 * 1024): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new SiteError('JSON_REQUIRED', 415);
  const reader = request.body?.getReader();
  if (!reader) throw new SiteError('JSON_REQUIRED');
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > max) { await reader.cancel(); throw new SiteError('REQUEST_TOO_LARGE', 413); }
      chunks.push(chunk.value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch (e) { if (e instanceof SiteError) throw e; throw new SiteError('INVALID_JSON'); }
}
export function siteErrorResponse(error: unknown) {
  if (!(error instanceof SiteError)) console.error('[SiteHosting] Request failed', error);
  return Response.json({ error: error instanceof SiteError ? error.message : 'Site request failed', code: error instanceof SiteError ? error.code : 'SITE_INTERNAL_ERROR' }, { status: error instanceof SiteError ? error.status : 500, headers: { 'Cache-Control': 'no-store' } });
}
export function requireSameOrigin(request: Request, expected: string) {
  if (request.headers.get('origin') !== expected) throw new SiteError('ORIGIN_DENIED', 403);
}
