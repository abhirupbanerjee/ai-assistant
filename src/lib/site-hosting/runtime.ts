import { NextRequest, NextResponse } from 'next/server';
import { getSiteBySubdomain, readSiteRecords, writeSiteRecord, deleteSiteRecord, siteSession, loginSiteUser, logoutSiteUser, recordSiteHit } from '@/lib/db/compat';
import { hostingConfig, resolveSiteHost, siteOrigin, SiteError } from '@/lib/site-hosting/policy';
import { readSiteManifest, readSiteFile } from '@/lib/site-hosting/store';
import { checkPreviewToken } from '@/lib/site-hosting/tokens';
import { readBoundedJson, requireSameOrigin, siteErrorResponse } from '@/lib/site-hosting/http';

const sessionCookie = process.env.NODE_ENV === 'production' ? '__Host-site-session' : 'site-session';
const previewCookie = process.env.NODE_ENV === 'production' ? '__Host-site-preview' : 'site-preview';
const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/' };
// No `sandbox` directive: it would block top-level navigation between the site's
// own pages. Framing is already prevented by frame-ancestors + X-Frame-Options.
const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; worker-src 'none'",
};
if (process.env.NODE_ENV === 'production') SECURITY_HEADERS['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
function loginPage(preview: boolean) {
  return `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Site login</title>
  <style>body{font:18px system-ui;max-width:26rem;margin:10vh auto;padding:1rem}input,button{display:block;padding:.8rem;margin:.6rem 0;width:100%;box-sizing:border-box}#error{color:#b00}#hint{font-size:14px;color:#555}</style>
  <h1>Sign in to this website</h1><p>Use the account provided by the website owner.</p>${preview ? '<p id="hint">Preview mode: sign-in is tested against this revision’s separate preview database.</p>' : ''}
  <form id="login"><label>Username<input name="username" autocomplete="username" required maxlength="100"></label><label>Password<input name="password" type="password" autocomplete="current-password" required maxlength="72"></label><button>Sign in</button><p id="error" role="alert"></p></form>
  <script>document.getElementById('login').onsubmit = async e => {
    e.preventDefault();
    const error = document.getElementById('error');
    try {
      const r = await fetch('/__site/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});
      const json = r.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json' ? await r.json() : null;
      if (r.ok && json?.success === true) { location.href=new URLSearchParams(location.search).get('__edit') === '1' ? location.pathname + '?__edit=1' : '/'; return; }
      if (r.status === 401 && json?.code === 'INVALID_SITE_CREDENTIALS') { error.textContent='Invalid username or password.'; return; }
    } catch { /* Network errors and malformed JSON are not credential failures. */ }
    error.textContent='The sign-in service did not respond as expected. Please try again.';
  };</script></html>`;
}
type RuntimeProject = Pick<NonNullable<Awaited<ReturnType<typeof getSiteBySubdomain>>>, 'id' | 'subdomain' | 'paused' | 'draft_revision' | 'live_revision'> & { seed_epoch?: number };
type SiteLookup = (subdomain: string) => Promise<RuntimeProject | undefined>;
export async function serveSite(request: NextRequest, subdomain: string, lookupSite: SiteLookup = getSiteBySubdomain) {
  let response: Response;
  try {
    const { base } = hostingConfig();
    const host = resolveSiteHost(request.headers.get('host') || '', base);
    if (!host || host.subdomain !== subdomain) throw new SiteError('SITE_NOT_FOUND', 404);
    // Only a pathname in the hosted file/API alphabet, never a URL, query or
    // encoded alternate spelling. Keep directory index paths (e.g. /docs/).
    const path = request.headers.get('x-hosted-site-path');
    if (!path || !/^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\/?)?$/.test(path)) {
      throw new SiteError('SITE_NOT_FOUND', 404);
    }
    const project = await lookupSite(subdomain);
    if (!project || (!host.preview && project.paused)) throw new SiteError('SITE_NOT_FOUND', 404);
    const revision = host.preview ? project.draft_revision : project.live_revision;
    if (!revision) throw new SiteError('SITE_NOT_FOUND', 404);
    const origin = siteOrigin(subdomain, host.preview);
    // All state-changing site requests need an exact Origin, not only POST.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) requireSameOrigin(request, origin);
    if (host.preview) {
      const token = request.nextUrl.searchParams.get('__preview');
      if (token) {
        if (!checkPreviewToken(token, project.id, revision)) throw new SiteError('PREVIEW_LINK_EXPIRED', 403);
        const redirect = NextResponse.redirect(origin + (request.nextUrl.searchParams.get('__edit') === '1' ? '/?__edit=1' : '/'));
        redirect.cookies.set(previewCookie, token, { ...cookieOptions, sameSite: 'lax', maxAge: 1800 });
        response = redirect;
        return secure(response);
      }
      if (!checkPreviewToken(request.cookies.get(previewCookie)?.value || '', project.id, revision)) throw new SiteError('PREVIEW_LINK_REQUIRED', 403);
    }
    const manifest = await readSiteManifest(project.id, revision);
    const dbRevision = host.preview ? revision : undefined;
    const sessionToken = request.cookies.get(sessionCookie)?.value;
    // Preview mirrors live auth exactly for login-enabled sites (anonymous → login
    // page, signed-in → content) so the owner approves what visitors will see.
    // Login-disabled previews keep the synthetic signed-in visitor.
    const userId = host.preview && !manifest.login ? '__preview__' : siteSession(project.id, sessionToken, dbRevision);
    if (path === '/__site/login') {
      if (!manifest.login) throw new SiteError('LOGIN_NOT_AVAILABLE', 404);
      if (request.method === 'GET') response = new Response(loginPage(host.preview), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      else {
        const body = await readBoundedJson(request, 2048);
        if (typeof body.username !== 'string' || typeof body.password !== 'string') throw new SiteError('INVALID_SITE_CREDENTIALS', 401);
        // Preview sign-in is validated against the revision's own preview database,
        // so the owner can smoke-test the real login flow before approving.
        const token = await loginSiteUser(project.id, body.username, body.password, dbRevision);
        const json = NextResponse.json({ success: true });
        json.cookies.set(sessionCookie, token, { ...cookieOptions, maxAge: 86400 });
        response = json;
      }
    } else if (path === '/__site/logout' && request.method === 'POST') {
      logoutSiteUser(project.id, request.cookies.get(sessionCookie)?.value || '', dbRevision);
      const json = NextResponse.json({ success: true });
      json.cookies.set(sessionCookie, '', { ...cookieOptions, maxAge: 0 });
      response = json;
    } else if (path === '/__site/me') {
      response = Response.json({ authenticated: !!userId, preview: host.preview });
    } else if (manifest.login && !userId) {
      response = path.startsWith('/__site/') ? Response.json({ error: 'Site login required', code: 'SITE_LOGIN_REQUIRED' }, { status: 401 }) : new Response(loginPage(host.preview), { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    } else if (path.startsWith('/__site/data/')) {
      if (userId === '!smoke' && request.method !== 'GET') throw new SiteError('SMOKE_READ_ONLY', 403);
      const rest = path.slice('/__site/data/'.length);
      const slash = rest.indexOf('/');
      const [name, recordId] = slash === -1 ? [rest, undefined] : [rest.slice(0, slash), rest.slice(slash + 1)];
      const collection = manifest.collections.find(c => c.name === name);
      if (!collection || recordId === '') throw new SiteError('COLLECTION_NOT_FOUND', 404);
      if (collection.access === 'private' && !userId) throw new SiteError('SITE_LOGIN_REQUIRED', 401);
      const recordOwner = collection.access === 'private' ? userId! : '';
      if (request.method === 'GET') response = Response.json({ records: readSiteRecords(project.id, name, recordOwner, dbRevision, project.seed_epoch) });
      else {
        // Public collections are strictly read-only: neither writes nor deletes.
        if (collection.access === 'public-read') throw new SiteError('COLLECTION_READ_ONLY', 403);
        if (request.method === 'DELETE') {
          if (!recordId) throw new SiteError('RECORD_NOT_FOUND', 404);
          deleteSiteRecord(project.id, name, recordOwner, recordId, dbRevision);
          response = Response.json({ success: true });
        } else {
          if (request.method !== 'POST' || recordId !== undefined) throw new SiteError('METHOD_NOT_ALLOWED', 405);
          const body = await readBoundedJson(request, 20000);
          if (body.id !== undefined && typeof body.id !== 'string') throw new SiteError('INVALID_RECORD_ID');
          const record = writeSiteRecord(project.id, name, recordOwner, body.data, body.id, dbRevision, project.seed_epoch);
          response = Response.json({ id: record.id, record });
        }
      }
    } else {
      if (request.method !== 'GET' && request.method !== 'HEAD') throw new SiteError('METHOD_NOT_ALLOWED', 405);
      const file = await readSiteFile(project.id, revision, path);
      // Live HTML page views are the only analytics signal; preview/assets/API are not counted.
      if (!host.preview && file.path.endsWith('.html') && !path.startsWith('/__site/')) {
        try { recordSiteHit(project.id, file.path); } catch { /* analytics must never break serving */ }
      }
      // Explicit editor view only. The link carries no authority, cookies or query
      // data. The assistant independently checks ownership and revision freshness.
      if (file.path.endsWith('.html') && request.nextUrl.searchParams.get('__edit') === '1') {
        const link = new URL('/sites', hostingConfig().app.origin);
        link.searchParams.set('edit', subdomain);
        link.searchParams.set('revision', revision);
        link.searchParams.set('page', file.path);
        const badge = '<a href="' + link.href.replaceAll('&', '&amp;') +
          '" target="_blank" rel="noopener noreferrer" style="position:fixed;bottom:16px;right:16px;z-index:2147483647;padding:10px 16px;border-radius:24px;background:#172554;color:white;font:600 15px system-ui">Edit in chat</a>';
        // Keep the opt-in link on local HTML navigation without forwarding
        // credentials or altering forms, data calls or off-site links.
        const navigation = `<script>
          for (const a of document.querySelectorAll('a[href]')) {
            const url = new URL(a.href, location.href);
            if (url.origin === location.origin && !url.pathname.startsWith('/__site/') &&
                !a.hasAttribute('download') && !a.getAttribute('href').startsWith('#') &&
                (!url.pathname.split('/').pop().includes('.') || url.pathname.endsWith('.html'))) {
              url.searchParams.set('__edit', '1');
              a.href = url.href;
            }
          }
        </script>`;
        return secure(new Response(file.content.toString() + navigation + badge, { headers: { 'Content-Type': file.contentType } }));
      }
      // Files are immutable but these URLs follow mutable preview/live pointers.
      const etag = `"${project.id}:${revision}:${file.path}"`;
      const cacheControl = 'private, no-cache';
      if (request.headers.get('if-none-match') === etag) response = new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': cacheControl } });
      else response = new Response(new Uint8Array(file.content), { headers: { 'Content-Type': file.contentType, ETag: etag, 'Cache-Control': cacheControl } });
    }
  } catch (e) { response = siteErrorResponse(e); }
  return secure(response);
}
function secure(response: Response) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    // File responses choose their own cache policy; never clobber it with no-store.
    if (key === 'Cache-Control' && response.headers.has(key)) continue;
    response.headers.set(key, value);
  }
  return response;
}
