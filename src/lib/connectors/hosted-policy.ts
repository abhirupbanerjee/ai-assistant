import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isMcpEnabled } from '../mcp/config';
import type { ConnectorPrincipal, SourcePolicy } from '@/types/hosted-connectors';

export const NOTION_MCP_RESOURCE = 'https://mcp.notion.com/mcp';
export const NOTION_MCP_ISSUER = 'https://mcp.notion.com';

export class HostedConnectorError extends Error {
  constructor(public readonly code: string, public readonly status = 409) {
    super(code);
  }
}
export function hostedCapabilities() {
  const hosted = isMcpEnabled() && process.env.HOSTED_KB_ENABLED === 'true';
  return {
    hosted,
    authoritativeReads: hosted && process.env.CONNECTOR_AUTHORITY_ENABLED === 'true',
    taskWrites: hosted && process.env.NOTION_TASK_WRITES_ENABLED === 'true',
  };
}
export function requireHostedStorage() {
  if (!hostedCapabilities().hosted) throw new HostedConnectorError('HOSTED_DISABLED', 503);
  if (process.env.DATABASE_PROVIDER !== 'postgres') throw new HostedConnectorError('POSTGRES_REQUIRED', 503);
}
export function assertPrincipal(principal: ConnectorPrincipal) {
  if (!Number.isSafeInteger(principal.userId) || principal.userId <= 0 ||
      !Number.isSafeInteger(principal.organizationId) || principal.organizationId <= 0) {
    throw new HostedConnectorError('PRINCIPAL_REQUIRED', 403);
  }
}
export function validateSourcePolicy(value: unknown): asserts value is SourcePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HostedConnectorError('INVALID_SOURCE_POLICY', 400);
  const policy = value as Record<string, unknown>;
  if (policy.version !== 1 || !['auto', 'selected'].includes(String(policy.mode)) || typeof policy.webEnabled !== 'boolean') {
    throw new HostedConnectorError('INVALID_SOURCE_POLICY', 400);
  }
  if (policy.mode === 'selected' && (policy.webEnabled !== false || !Array.isArray(policy.sources) || !policy.sources.length ||
      new Set(policy.sources).size !== policy.sources.length ||
      policy.sources.some(s => typeof s !== 'string' || !['notion', 'google_drive', 'onedrive'].includes(s)))) {
    throw new HostedConnectorError('INVALID_SOURCE_POLICY', 400);
  }
}
/** Sorted keys, case-sensitive values, array order retained. Not the legacy query hash. */
export function connectorDigest(value: unknown): string {
  const canonical = (v: unknown): string => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
    }
    throw new HostedConnectorError('NON_JSON_VALUE', 400);
  };
  return createHash('sha256').update(canonical(value)).digest('hex');
}
function encryptionKey(): Buffer {
  const key = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  if (!key || !/^[a-f\d]{64}$/i.test(key)) throw new HostedConnectorError('ENCRYPTION_REQUIRED', 503);
  return Buffer.from(key, 'hex');
}
/** AAD prevents moving an encrypted bundle to another actor, connection or purpose. */
export function sealConnectorSecret(value: unknown, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}
export function openConnectorSecret<T>(value: string, context: string): T {
  const key = encryptionKey();
  try {
    const [version, iv, tag, body, extra] = value.split('.');
    if (version !== 'v1' || !iv || !tag || !body || extra) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')) as T;
  } catch {
    throw new HostedConnectorError('RECONNECT_REQUIRED');
  }
}
/** Official hosted service only. No redirects, userinfo, ports, fragments or alternate hosts. */
export function officialNotionUrl(value: string): URL {
  const url = new URL(value);
  if (url.origin !== NOTION_MCP_ISSUER || url.username || url.password || url.hash) {
    throw new HostedConnectorError('UNTRUSTED_OAUTH_ENDPOINT', 502);
  }
  return url;
}
export function hostedCallbackUrl(): string {
  const url = new URL(process.env.NEXTAUTH_URL || '');
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw new HostedConnectorError('INVALID_APP_ORIGIN', 503);
  }
  return `${url.origin}/api/connectors/notion-mcp/callback`;
}
