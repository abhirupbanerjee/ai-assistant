/** Pure hosting policy: imported by the Next.js proxy, routes and database-free tests. */
export const SITE_STAGES = ['plan', 'design', 'build', 'preview', 'deploy', 'maintain'] as const;
export type SiteStage = typeof SITE_STAGES[number];
export class SiteError extends Error {
  constructor(public code: string, public status = 400) { super(code); }
}
export const LIMITS = { sites: 10, revisions: 20, files: 80, pages: 20, bytes: 5 * 1024 * 1024, records: 1000, recordBytes: 16384, collections: 20 };
const RESERVED = new Set(['www', 'api', 'admin', 'app', 'auth', 'mail', 'preview', 'status', 'static', 'cdn', 'localhost']);
export function validateSubdomain(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{2,39}$/.test(value) || value.endsWith('-') || value.includes('--') || RESERVED.has(value)) throw new SiteError('INVALID_SUBDOMAIN');
  return value;
}
export function hostingConfig(env = process.env) {
  if (env.SITE_HOSTING_ENABLED !== 'true') throw new SiteError('SITE_HOSTING_DISABLED', 503);
  let base: URL;
  let app: URL;
  try { base = new URL(env.SITE_BASE_URL || ''); app = new URL(env.NEXTAUTH_URL || ''); } catch { throw new SiteError('SITE_HOSTING_NOT_CONFIGURED', 503); }
  for (const url of [base, app]) {
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        (url.protocol !== 'https:' && !(env.NODE_ENV !== 'production' && url.protocol === 'http:'))) throw new SiteError('SITE_HOSTING_NOT_CONFIGURED', 503);
  }
  if (!env.SITE_SIGNING_SECRET || env.SITE_SIGNING_SECRET.length < 32) throw new SiteError('SITE_SIGNING_SECRET_REQUIRED', 503);
  return { base, app, secret: env.SITE_SIGNING_SECRET };
}
export function siteOrigin(subdomain: string, preview = false, env = process.env): string {
  const { base } = hostingConfig(env);
  validateSubdomain(subdomain);
  return `${base.protocol}//${preview ? 'preview--' : ''}${subdomain}.${base.host}`;
}
/** Host is taken from Host, never from a caller-supplied x-site-* header. */
export function resolveSiteHost(host: string, base: URL): { subdomain: string; preview: boolean } | null {
  const suffix = `.${base.host}`;
  if (!host.toLowerCase().endsWith(suffix)) return null;
  let label = host.toLowerCase().slice(0, -suffix.length);
  const preview = label.startsWith('preview--');
  if (preview) label = label.slice(9);
  try { return { subdomain: validateSubdomain(label), preview }; } catch { return null; }
}
export function safeFilePath(value: string): string {
  if (!value || value.length > 180 || !/^[a-zA-Z0-9_./-]+$/.test(value) || value.startsWith('/') || value.split('/').some(p => !p || p === '.' || p === '..' || p.startsWith('.'))) throw new SiteError('INVALID_FILE_PATH');
  if (!/\.(html|css|js|json|txt|png|jpg|jpeg|webp|gif|ico|woff2)$/.test(value)) throw new SiteError('UNSUPPORTED_FILE_TYPE');
  return value;
}
/** Executable/source formats are UTF-8 strings; everything else must arrive as base64 with a matching signature. */
export const TEXT_SOURCE_EXTENSIONS = /\.(html|css|js|json|txt)$/;
export const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff2']);
export const RECORD_ID_PATTERN = /^[a-zA-Z0-9-]{1,80}$/;
export const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
/** Validate a base64-decoded asset against known magic bytes so served Content-Type can never be spoofed. */
function decodeAsset(path: string, content: unknown): number {
  if (!content || typeof content !== 'object' || Array.isArray(content) || typeof (content as { base64?: unknown }).base64 !== 'string') throw new SiteError('INVALID_ASSET_ENCODING');
  const data = Buffer.from((content as { base64: string }).base64, 'base64');
  const ext = path.slice(path.lastIndexOf('.'));
  const ascii = (start: number, length: number) => data.subarray(start, start + length).toString('latin1');
  const valid = !data.length ? false :
    ext === '.png' ? data[0] === 0x89 && ascii(1, 3) === 'PNG' && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a :
    ext === '.jpg' || ext === '.jpeg' ? data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff :
    ext === '.gif' ? ascii(0, 4) === 'GIF8' :
    ext === '.webp' ? ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' :
    ext === '.ico' ? data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0 :
    ext === '.woff2' ? ascii(0, 4) === 'wOF2' : false;
  if (!valid) throw new SiteError('ASSET_SIGNATURE_MISMATCH');
  return data.length;
}
export type SiteFiles = Record<string, string | { base64: string }>;
export interface SiteCollection { name: string; access: 'public-read' | 'private'; seed: Array<Record<string, unknown>> }
export interface SiteManifest { login: boolean; collections: SiteCollection[]; files: string[] }
export function validateBuild(input: unknown): { files: SiteFiles; manifest: SiteManifest } {
  if (!input || typeof input !== 'object') throw new SiteError('INVALID_BUILD');
  const build = input as Record<string, unknown>;
  const files = build.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new SiteError('FILES_REQUIRED');
  const entries = Object.entries(files);
  if (!entries.length || entries.length > LIMITS.files || !Object.hasOwn(files, 'index.html')) throw new SiteError('INDEX_HTML_REQUIRED_OR_TOO_MANY_FILES');
  let bytes = 0;
  for (const [path, content] of entries) {
    safeFilePath(path);
    if (BINARY_EXTENSIONS.has(path.slice(path.lastIndexOf('.')))) bytes += decodeAsset(path, content);
    else {
      // Executable front-end source must be UTF-8 text, never an encoded payload.
      if (!TEXT_SOURCE_EXTENSIONS.test(path) || typeof content !== 'string') throw new SiteError('INVALID_SOURCE_FILE');
      bytes += new TextEncoder().encode(content).length;
    }
  }
  if (bytes > LIMITS.bytes || entries.filter(([p]) => p.endsWith('.html')).length > LIMITS.pages) throw new SiteError('BUILD_QUOTA_EXCEEDED', 413);
  const collections = build.collections ?? [];
  if (!Array.isArray(collections) || collections.length > LIMITS.collections || (build.login !== undefined && typeof build.login !== 'boolean')) throw new SiteError('INVALID_COLLECTIONS');
  const seen = new Set<string>();
  for (const c of collections) {
    if (!c || typeof c.name !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(c.name) || seen.has(c.name) || !['public-read', 'private'].includes(c.access) || !Array.isArray(c.seed) || c.seed.length > LIMITS.records) throw new SiteError('INVALID_COLLECTION');
    if (c.access === 'private' && build.login !== true) throw new SiteError('PRIVATE_DATA_REQUIRES_LOGIN');
    if (c.access === 'private' && c.seed.length) throw new SiteError('PRIVATE_SEEDS_NOT_SUPPORTED');
    seen.add(c.name);
    for (const record of c.seed) validateRecord(record);
    bytes += new TextEncoder().encode(JSON.stringify(c.seed)).length;
  }
  if (bytes > LIMITS.bytes) throw new SiteError('BUILD_QUOTA_EXCEEDED', 413);
  return { files: files as SiteFiles, manifest: { login: build.login === true, collections, files: entries.map(([p]) => p) } };
}
export function validateRecord(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || new TextEncoder().encode(JSON.stringify(value)).length > LIMITS.recordBytes) throw new SiteError('INVALID_RECORD');
}
export function assertStage(stage: SiteStage, allowed: SiteStage[]) {
  if (!allowed.includes(stage)) throw new SiteError('INVALID_LIFECYCLE_TRANSITION', 409);
}
export function assertRevision(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) throw new SiteError('INVALID_REVISION');
  return value;
}
