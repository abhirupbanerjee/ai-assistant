import { createHmac, timingSafeEqual } from 'node:crypto';
import { hostingConfig } from './policy';

export function makePreviewToken(site: string, revision: string, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ site, revision, exp: now + 30 * 60_000 })).toString('base64url');
  const sig = createHmac('sha256', hostingConfig().secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}
export function checkPreviewToken(token: string, site: string, revision: string, now = Date.now()): boolean {
  if (token.length > 1024) return false;
  try {
    const [body, signature, extra] = token.split('.');
    if (extra || !body || !signature) return false;
    const expected = createHmac('sha256', hostingConfig().secret).update(body).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload.site === site && payload.revision === revision && typeof payload.exp === 'number' && payload.exp > now && payload.exp <= now + 30 * 60_000;
  } catch { return false; }
}
