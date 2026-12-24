import { getCurrentUser } from '../auth';
import { getReadyDb } from '../db/kysely';
import { isSameOrigin } from '../http-origin';
import { readBoundedJson } from '../site-hosting/http';
import { directory, deny, RegistryError, type Store } from './directory';
import { asSelection, matchSuggestions, surfaces, type Surface } from './catalogue';
import { rateLimitMiddleware } from '../rate-limiter';
import type { NextRequest } from 'next/server';

type Input = Record<string, unknown>;
export function endpoint(
  handler: (db: Store, user: number, input: Input, req: NextRequest) => Promise<unknown>,
  admin = false,
) {
  return async (req: NextRequest) => {
    const json = (data: unknown, status = 200) =>
      Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
    try {
      const write = req.method !== 'GET';
      if (
        req.headers.has('x-agent-bot-api-key') ||
        req.headers.has('x-workspace-slug') ||
        (write && (!isSameOrigin(req) || !req.headers.get('origin')))
      )
        return json({ error: 'Access denied.' }, 403);
      const actor = await getCurrentUser();
      if (!actor || (admin && !actor.isAdmin)) return json({ error: 'Access denied.' }, 403);
      if (write) {
        const limited = rateLimitMiddleware(req, { maxRequests: 20, windowMs: 60000 });
        if (limited) return limited;
      }
      const db = await getReadyDb();
      const row = await db.selectFrom('users').select('id').where('email', '=', actor.email).executeTakeFirst();
      if (!row) return json({ error: 'Account unavailable.' }, 403);
      const data = write ? await readBoundedJson(req, 20000) : Object.fromEntries(req.nextUrl.searchParams);
      return json(await handler(db, row.id, data, req));
    } catch (e) {
      if (e instanceof RegistryError) return json({ error: e.message }, 409);
      return json({ error: 'Unable to complete this request. Refresh and try again.' }, 400);
    }
  };
}
export const discovery = endpoint(async (db, user, input, req) => {
  const surface = (input.surface ?? 'chat') as Surface;
  if (!surfaces.includes(surface)) throw deny();
  const thread = typeof input.threadId === 'string' ? input.threadId : undefined;
  const category = input.categoryId == null ? undefined : Number(input.categoryId);
  const { options, available, rules } = await directory(db, { surface, user, thread, category });
  if (req.nextUrl.pathname.endsWith('/preview')) {
    const selection = asSelection(input.selection);
    const plan = options.find(
      (o) => o.id === selection.id && o.kind === selection.kind && o.version === selection.version,
    );
    if (!plan) throw deny();
    return { plan };
  }
  if (req.nextUrl.pathname.endsWith('/recommend'))
    return { options: matchSuggestions(String(input.message ?? ''), options, rules) };
  const teams = options.filter((o) => o.kind === 'team');
  if (req.nextUrl.pathname.endsWith('/teams')) return { teams };
  return {
    agents: available.map((a) => ({
      id: a.id,
      name: a.name,
      roleFamily: a.role_family,
      categoryId: a.category_id,
    })),
    teams,
    options,
    rules,
  };
});
