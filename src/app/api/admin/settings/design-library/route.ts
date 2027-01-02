import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sql } from 'kysely';
import { getCurrentUser, isAdminRole } from '@/lib/auth';
import { resolveUserOrganizationId } from '@/lib/org-membership';
import { getReadyDb } from '@/lib/db/kysely';
import { active, audit, control, nominations, setVersion, type Version } from '@/lib/design-library/store';
import { Blocked, spending } from '@/lib/design-library/budget';
import { score } from '@/lib/design-library/certify';
import { starters, pilot } from '@/lib/design-library/catalog';
import { seedStories } from '@/lib/design-library/story-examples';
import type { StoryRow } from '@/lib/design-library/story-research';
import { decide, manual, queueManual, reviewCommand } from '@/lib/design-library/catalogue-actions';
import { getActiveModels } from '@/lib/db/compat/enabled-models';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const key = z.string().min(1).max(100);
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('consent'), enabled: z.boolean() }),
  z.object({ action: z.literal('manual'), request: manual, confirmed: z.literal(true) }).strict(),
  reviewCommand,
  z.object({ action: z.literal('pilot') }),
  z.object({ action: z.literal('gallery') }),
  z.object({ action: z.literal('story'), id: key, disable: z.boolean() }),
  z.object({
    action: z.literal('approve'),
    slot: key,
    votes: z.record(z.string(), z.enum(['a', 'b', 'tie'])),
    confirmed: z.literal(true),
  }),
  z.object({
    action: z.literal('version'),
    id: key,
    version: z.number().int().positive(),
    disable: z.boolean(),
  }),
  z.object({
    action: z.literal('settings'),
    stage: z.number().int().min(1).max(4),
    hour: z.number().int().min(0).max(23),
    budget: z.number().int().min(0).max(1000),
    search_micros: z.number().int().min(0).max(1000000),
    weekly: z.boolean(),
    catalogue_weekly: z.boolean().optional(),
    catalogue_author: key.optional(),
    catalogue_reviewer: key.optional(),
    story_weekly: z.boolean().optional(),
    paused: z.boolean(),
    author: key,
    reviewer: key.or(z.literal('')),
  }),
]);
async function handle(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdminRole(user.role))
    return reply({ error: 'Administrator access required' }, user ? 403 : 401);
  const global = user.role === 'super_admin';
  const db = await getReadyDb();
  const org = await resolveUserOrganizationId(user);
  const canConsent =
    !!org &&
    (global ||
      !!(
        await sql`SELECT 1 FROM organization_memberships m
    JOIN users u ON m.user_id=u.id WHERE u.email=${user.email} AND m.organization_id=${org}
    AND m.role='org_admin' AND m.status='active'`.execute(db)
      ).rows.length);
  if (request.method === 'GET') {
    const consent =
      canConsent && !!(await sql`SELECT 1 FROM design_consent WHERE org=${org}`.execute(db)).rows.length;
    if (!global) return reply({ global, canConsent, consent });
    const asset = new URL(request.url).searchParams.get('asset');
    if (asset) {
      const sample = (
        await sql<{
          file: Buffer;
          mime: string;
        }>`SELECT file,mime FROM design_samples WHERE key=${asset}`.execute(db)
      ).rows[0];
      if (!sample || !/^[a-z0-9-]{1,100}$/.test(asset)) return reply({ error: 'Missing sample' }, 404);
      const headers = new Headers({
        'Cache-Control': 'private, no-store',
        'Content-Type': sample.mime,
        'X-Content-Type-Options': 'nosniff',
      });
      if (sample.mime !== 'image/jpeg')
        headers.set('Content-Disposition', 'attachment; filename="' + asset + '.pptx"');
      return new Response(new Uint8Array(sample.file), { headers });
    }
    const { answers: _, ...config } = await control(db);
    const [live, usage, spend, versions, jobs, history, enabled, stories, catalogue] = await Promise.all([
      active(db),
      nominations(db, true),
      spending(db),
      sql<Version>`SELECT * FROM design_versions ORDER BY created_at DESC`.execute(db),
      sql`SELECT slot,state,queued,ended,detail,allowance,
        (SELECT coalesce(sum(actual),0) FROM design_ledger l WHERE l.slot=j.slot) AS spent,
        (SELECT coalesce(sum(reserved),0) FROM design_ledger l WHERE l.slot=j.slot AND actual IS NULL) AS pending
        FROM design_jobs j ORDER BY queued DESC LIMIT 12`.execute(db),
      sql`SELECT at,actor,action,detail FROM design_history ORDER BY entry DESC LIMIT 30`.execute(db),
      getActiveModels(),
      sql<StoryRow>`SELECT id,topic,structure,example,evidence,status,slot FROM design_stories
        ORDER BY created_at DESC LIMIT 100`.execute(db),
      sql`SELECT c.*,coalesce((SELECT sum(coalesce(actual,reserved)) FROM design_ledger l WHERE l.slot=c.slot),0) AS cost
        FROM design_catalogue c ORDER BY c.created_at DESC`.execute(db),
    ]);
    const models = enabled
      .filter(
        (m) =>
          (m.providerId === 'openai' || m.providerId === 'anthropic') &&
          m.enabled &&
          m.providerEnabled !== false &&
          m.inputCostPer1M! > 0 &&
          m.outputCostPer1M! > 0 &&
          m.maxInputTokens! > 0,
      )
      .map((m) => ({ id: m.id, vision: m.visionCapable }));
    const layouts = starters.map((d) => ({
      ...(live.find((v) => v.id === d.id) ?? d),
      disabled: !live.some((v) => v.id === d.id),
    }));
    return reply({
      global,
      canConsent,
      consent,
      config,
      usage,
      spend,
      layouts,
      sampleKeys: (await sql<{ key: string }>`SELECT key FROM design_samples`.execute(db)).rows.map(
        (r) => r.key,
      ),
      stories: [
        ...seedStories().map(({ structure, example }) => ({
          id: 'story-' + structure.topic,
          structure,
          example,
          status: 'starter',
        })),
        ...stories.rows.map(({ id, structure, example, status, slot, evidence }) => ({
          id,
          structure,
          status,
          slot,
          evidence,
          example: status === 'quarantined' ? undefined : example,
        })),
      ],
      catalogue: catalogue.rows,
      models,
      versions: versions.rows,
      jobs: jobs.rows,
      history: history.rows,
      pilot: pilot.map((d) => d.id),
    });
  }
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return reply({ error: 'Expected JSON' }, 415);
  const parsed = command.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: 'Invalid library command' }, 400);
  const a = parsed.data;
  if (a.action === 'consent' ? !canConsent : !global) return reply({ error: 'Insufficient privileges' }, 403);
  const result = await db.transaction().execute(async (tx) => {
    const c = await control(tx, true);
    if (a.action === 'consent') {
      if (a.enabled)
        await sql`INSERT INTO design_consent(org) VALUES(${org}) ON CONFLICT DO NOTHING`.execute(tx);
      else await sql`DELETE FROM design_consent WHERE org=${org}`.execute(tx);
    } else if (a.action === 'manual') {
      const slot = await queueManual(tx, c, a.request);
      await audit(tx, user.email, 'manual', { slot, baseId: a.request.baseId, revise: a.request.revise });
      return { ok: true, slot };
    } else if (a.action === 'catalogue') {
      await decide(tx, a);
    } else if (a.action === 'story') {
      const change = await sql`UPDATE design_stories SET status=${a.disable ? 'disabled' : 'published'}
        WHERE id=${a.id} AND status=${a.disable ? 'published' : 'disabled'} RETURNING id`.execute(tx);
      if (!change.rows.length) throw new Blocked('Story missing, quarantined or already updated');
    } else if (a.action === 'settings') {
      const classic = !(a.catalogue_weekly ?? c.catalogue_weekly);
      if (a.weekly && a.reviewer && a.author === a.reviewer)
        throw new Blocked('Use a separate vision reviewer for weekly research');
      if (!a.paused && !c.approved_at) throw new Blocked('Complete pilot sign-off first');
      if (a.weekly && !a.paused && ((classic && !a.reviewer) || !a.search_micros))
        throw new Blocked('Choose distinct models and set the search price');
      const author = a.catalogue_author ?? c.catalogue_author;
      const reviewer = a.catalogue_reviewer ?? c.catalogue_reviewer;
      if (author === reviewer) throw new Blocked('Select a different storyboard reviewer');
      await sql`UPDATE design_control SET catalogue_author=${author},catalogue_reviewer=${reviewer},
        catalogue_weekly=${a.catalogue_weekly ?? c.catalogue_weekly},stage=${a.stage},paused=${a.paused},weekly=${a.weekly},story_weekly=${a.story_weekly ?? c.story_weekly},hour=${a.hour},
        budget=${a.budget},search_micros=${a.search_micros},author=${a.author},reviewer=${a.reviewer},changed_at=now()`.execute(
        tx,
      );
    } else if (a.action === 'pilot' || a.action === 'gallery') {
      if (a.action === 'gallery' && !c.approved_at) throw new Blocked('Complete pilot sign-off first');
      if (a.action === 'pilot' && c.approved_at) throw new Blocked('Pilot already approved');
      if ((await sql`SELECT 1 FROM design_jobs WHERE state IN ('queued','running')`.execute(tx)).rows.length)
        throw new Blocked('A run is already scheduled');
      await sql`INSERT INTO design_jobs(slot,state) VALUES(${(a.action === 'gallery' ? 'pilot-gallery-' : 'pilot-') + randomUUID()},'queued')`.execute(
        tx,
      );
    } else if (a.action === 'approve') {
      if (
        !c.answers ||
        !c.pilot ||
        c.approved_at ||
        c.pilot.slot !== a.slot ||
        (await sql`SELECT 1 FROM design_jobs WHERE state IN ('queued','running')`.execute(tx)).rows.length
      )
        throw new Blocked('No current completed pilot');
      const grade = score(c.answers, a.votes);
      await audit(tx, user.email, 'blind review', grade);
      if (!grade.passed)
        return {
          error:
            'Pilot remains off. ' +
            grade.wins +
            ' of 12 wins. Require 9 wins and no majority loss in any family.',
        };
      await sql`UPDATE design_control SET approved_at=now(),paused=false,answers=NULL,changed_at=now()`.execute(
        tx,
      );
    } else {
      await setVersion(tx, a.id, a.version, a.disable, user.email);
      return { ok: true };
    }
    await audit(
      tx,
      user.email,
      a.action,
      a.action === 'consent' ? { org, enabled: a.enabled } : a.action === 'approve' ? { slot: a.slot } : a,
    );
    return { ok: true };
  });
  return reply(result, 'error' in result ? 409 : 200);
}
async function route(r: Request) {
  try {
    return await handle(r);
  } catch (e) {
    return e instanceof Blocked
      ? reply({ error: e.message }, 409)
      : reply({ error: 'Design library unavailable' }, 503);
  }
}
export { route as GET, route as POST };
