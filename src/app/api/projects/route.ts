import {integrated,inspectCatalogue,propose,decide,impactReport,bindReview,defaults,terms,active,bind} from '@/lib/projects/definitions';
import {schedules,bindMonitor} from '@/lib/projects/monitor';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import { ApiError, requireDbUserId } from '../browser-sessions/_helpers';
import { getReadyDb } from '@/lib/db/kysely';
import { assertSurface, PreviewError, expectedArtifactOrigin } from '@/lib/artifact-preview/policy';
import { resolveSource } from '@/lib/artifact-preview/source';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { actorScope, authorize, enabled, missing, collect, inventory } from '@/lib/projects/context';
import {
  create,
  details,
  change,
  current,
  linkChat,
  saveDesign,
  prefer,
  refreshDesign,
  saveFile,
  getFile,
  stale,
} from '@/lib/projects/store';
import { devAccess } from '@/lib/dev/service';
import { verify } from '@/lib/projects/acceptance';
import { dashboard } from '@/lib/projects/dashboard';
import { operations, pilot } from '@/lib/projects/pilot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (v: unknown, status = 200) => Response.json(v, { status, headers });
const uuid = z.string().uuid();
const thread = z.string().min(1).max(160);
const label = z.string().trim().min(1).max(100);
const number = z.number().int().positive();
async function handle(request: Request) {
  try {
    if (!enabled()) throw missing();
    const post = request.method === 'POST';
    assertSurface(request.headers, post, expectedArtifactOrigin(request.url));
    const user = await requireDbUserId(),
      db = await getReadyDb();
    const a = await actorScope(db, user);
    const args: Record<string, unknown> = post
      ? await readBoundedJson(request)
      : Object.fromEntries(new URL(request.url).searchParams);
    const id = args.id ? uuid.parse(args.id) : undefined;
    if (!post && args.panel) {
      const tid = thread.parse(args.panel);
      const { project, items } = await inventory(db, a, tid);
      return json(
        project
          ? {
              id: project.id,
              name: project.name,
              files: items
                .filter((f) => f.thread !== tid)
                .map((f) => ({
                  name: f.filename,
                  chat: f.chat,
                  version: f.revision,
                  file: f.documentId.startsWith('project:') ? f.documentId.slice(8) : undefined,
                })),
            }
          : null,
      );
    }
    if (!post && !id) {
      const projects = (
        await sql`SELECT p.id,p.name,p.version,c.thread FROM private_projects p LEFT JOIN project_chats c ON c.project=p.id AND c.thread=${String(args.thread ?? '')}
 WHERE p.owner=${user} AND p.org IS NOT DISTINCT FROM ${a.org}::int ORDER BY p.updated DESC`.execute(db)
      ).rows;
      return json({ projects });
    }
    if (post && args.action === 'create')
      return json(await create(db, a, label.parse(args.name), thread.optional().parse(args.thread)));
    if (!id) throw missing();
    const p = await authorize(db, a, id);
    if (!post && args.file) {
      const file = await getFile(db, p, uuid.parse(args.file));
      return new Response(new Uint8Array(file.data), {
        headers: {
          ...headers,
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
        },
      });
    }
    const scope = await devAccess(db, user).catch((e) => {
      if (e instanceof SiteError) return undefined;
      throw e;
    });
    const dev = !!scope?.features.reviews && scope.org === a.org;
    const prototypes = dev && !!scope?.features.prototypes;
    if (!post) {
      if (args.preview && dev) {
        const design = await current(db, p, number.parse(Number(args.preview)));
        if (!design?.approved) throw missing();
        return json({ html: await dashboard(design.model, design.source) });
      }
      const available = (
        await sql`SELECT t.id,t.title FROM threads t WHERE t.user_id=${a.owner} AND t.organization_id IS NOT DISTINCT FROM ${a.org}::int
 AND NOT EXISTS(SELECT 1 FROM project_chats c WHERE c.thread=t.id) ORDER BY t.updated_at DESC LIMIT 100`.execute(
          db,
        )
      ).rows;
      const draftBlock = !dev || prototypes ? undefined
        : !scope?.sites ? 'Site hosting and the Site project tool must be enabled.'
        : !scope.changes ? 'Dev file changes are disabled.'
        : !scope.websites ? 'Dev website creation and private revisions are disabled.'
        : 'The Sites prototype workspace and website builder are disabled.';
      const integration=integrated()?{
        ...(await impactReport(db,p,dev,!!scope?.sites)),
        defaults:(p as typeof p & {chat_defaults?:unknown}).chat_defaults,
        models:(await (await import('@/lib/chat-models')).getChatModels()).map(m=>m.id),
        schedules: await schedules(db,p)
      }:undefined;
      return json({ ...(await details(db, a, id, dev, !!scope?.sites)), integration, available, dev, prototypes, draftBlock, handover:process.env.PROJECT_HANDOVER_ENABLED==='true', github:process.env.PROJECT_HANDOVER_GITHUB==='true'&&!!(scope?.git||scope?.createOwners.length),drive:process.env.PROJECT_HANDOVER_DRIVE==='true',onedrive:process.env.PROJECT_HANDOVER_ONEDRIVE==='true' });
    }
    const action = label.parse(args.action);
    if (action === 'check') {
      const tid = thread.parse(args.thread);
      const linked = (
        await sql`SELECT 1 FROM project_chats WHERE project=${id} AND thread=${tid}`.execute(db)
      ).rows.length;
      if (!linked) throw missing();
      return json(
        await collect(db, a, tid, z.string().max(2000).parse(args.query), undefined, undefined, {
          dev,
          sites: !!scope?.sites,
        }),
      );
    }
    const version = number.parse(args.version);
    if (version !== p.version) throw stale();
    if(action==='packagePreview'||action==='packageDeliver'){
      if(process.env.PROJECT_HANDOVER_ENABLED!=='true')throw missing();
      const {delivery}=await import('@/lib/projects/delivery');
      return await delivery(db,p,args,request,scope,headers);
    }
    if(action==='reviewFile'){
      const {runReview}=await import('@/lib/projects/file-review');
      const file=await getFile(db,p,uuid.parse(args.file));
      return json(await runReview(db,file,request.signal));
    }
    if(integrated() && action==='inspectCatalogue')return json(await inspectCatalogue(db,p,args.file));
    const created: { site: string; revision: string }[] = [];
    const result = await change(db, a, id, version, action, async (tx) => {
      if(integrated()){
        // A binding pins a definition version independently of the project edit lock.
        const binding = () => ({ ...args, version: number.parse(args.definitionVersion) });
        switch(action){
          case 'proposeDefinitions':
            if(args.design&&!dev)throw missing();
            if(!args.design && (await inspectCatalogue(tx,p,args.file)).digest!==args.reviewedDigest)throw stale();
            return propose(tx,p,args);
          case 'resolveConflict':
          case 'approveDefinitions':return decide(tx,p,args);
          case 'defaults':return defaults(tx,p,args);
          case 'bindReview':
            if(!dev)throw missing();
            return bindReview(tx,p,binding());
          case 'bindArtifact':{
            const r=await active(tx,p,binding());
            const f=await getFile(tx,p,uuid.parse(args.file));
            if(!(await sql`SELECT 1 FROM current_project_files WHERE project=${id} AND id=${f.id}`.execute(tx)).rows.length)throw stale();
            return bind(tx,p,r,'artifact',f.id,f.digest,{name:f.name});
          }
          case 'connectSite':
          case 'verifyConnection':{
            if(!prototypes||!scope?.sites)throw missing();
            const connection=await import('@/lib/projects/connected');
            return action==='connectSite'?connection.connect(tx,p,binding(),created):connection.verifyConnection(tx,p,binding());
          }
          case 'bindMonitor':return bindMonitor(tx,p,binding());
        }
      }
      switch (action) {
        case 'instructions':
          await sql`UPDATE private_projects SET instructions=${z.string().max(2000).parse(args.text)} WHERE id=${id}`.execute(
            tx,
          );
          break;
        case 'newChat':
        case 'link': {
          const tid = action === 'link' ? thread.parse(args.thread) : randomUUID();
          if (action === 'newChat')
            await sql`INSERT INTO threads(id,user_id,organization_id,title) VALUES(${tid},${user},${a.org},${p.name + ' · New chat'})`.execute(
              tx,
            );
          await linkChat(tx, p, tid);
          return { thread: tid };
        }
        case 'unlink':
          if (
            !(
              await sql`DELETE FROM project_chats WHERE project=${id} AND thread=${thread.parse(args.thread)} RETURNING thread`.execute(
                tx,
              )
            ).rows.length
          )
            throw missing();
          break;
        case 'pin':
        case 'unpin':
          await prefer(tx, p, uuid.parse(args.file), action === 'pin');
          if (dev) await refreshDesign(tx, p);
          break;
        case 'retryIndex': {
          const key = uuid.parse(args.file);
          const job =
            await sql`UPDATE project_index_jobs j SET state='queued',available=now(),attempts=0,lease=null
            WHERE file_id=${key} AND EXISTS (SELECT 1 FROM project_files f WHERE f.id=j.file_id AND f.project=${id}) AND state IN ('failed','partial') RETURNING id`.execute(
              tx,
            );
          if (!job.rows.length) throw stale();
          break;
        }
        case 'retain': {
          const src = await resolveSource(
            user,
            z.enum(['output', 'upload']).parse(args.kind),
            String(number.parse(args.file)),
          );
          if (
            src.row.organization_id !== a.org ||
            !(
              await sql`SELECT 1 FROM project_chats WHERE project=${id} AND thread=${src.row.thread_id} AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=${src.row.thread_id} AND (sp.policy::jsonb->>'mode') IS DISTINCT FROM 'auto') FOR UPDATE`.execute(
                tx,
              )
            ).rows.length
          )
            throw missing();
          await saveFile(tx, p, src.title, src.bytes, args.kind + ':' + String(args.file));
          if (dev) await refreshDesign(tx, p);
          break;
        }
        case 'upload': {
          const name = z
            .string()
            .max(150)
            .regex(/\.(docx|xlsx|pptx|pdf|csv|md|txt|json)$/i)
            .parse(args.name);
          const bytes = Buffer.from(z.string().min(1).parse(args.data), 'base64');
          await saveFile(tx, p, name, bytes, 'Project upload');
          if (dev) await refreshDesign(tx, p);
          break;
        }
        case 'remove': {
          const key = uuid.parse(args.file);
          if (
            (await sql`SELECT 1 FROM project_designs WHERE project=${id} AND workbook=${key}`.execute(tx))
              .rows.length
          )
            throw new SiteError('Workbook is pinned by a design.', 409);
          await sql`DELETE FROM project_files WHERE id=${key} AND project=${id}`.execute(tx);
          break;
        }
        case 'site':
          if (
            !scope?.sites ||
            !(
              await sql`INSERT INTO project_sites(site,project) SELECT id,${id}::uuid FROM site_projects WHERE owner_id=${user} AND id=${uuid.parse(args.site)} AND NOT deleting ON CONFLICT DO NOTHING RETURNING site`.execute(
                tx,
              )
            ).rows.length
          )
            throw missing();
          break;
        default: {
          if (!dev) throw missing();
          if (action === 'review') {
            if (
              !(
                await sql`INSERT INTO project_reviews(project,review) SELECT ${id}::uuid,id FROM dev_review_projects WHERE id=${uuid.parse(args.review)} AND owner=${user} AND org IS NOT DISTINCT FROM ${a.org}::int ON CONFLICT DO NOTHING RETURNING review`.execute(
                  tx,
                )
              ).rows.length
            )
              throw missing();
            break;
          }
          if (action === 'design') {
            const seed = number.max(2147483647).optional().parse(args.seed);
            const raw =
              args.example === 'pilot'
                ? pilot(seed)
                : args.example==='bfiu' ? (await import('@/lib/projects/bfiu')).bfiu()
                : args.example === 'operations'
                  ? operations(seed)
                  : args.model;
            return saveDesign(tx, p, raw, uuid.optional().parse(args.file));
          }
          const d = await current(tx, p);
          if (!d || d.stale || d.revision !== args.revision) throw stale();
          if (action === 'approve') {
            if(integrated()){
              const aliases=new Set(d.model.metrics.map(m=>m.id.toUpperCase()));
              if((await terms(tx,id)).some(r=>aliases.has(r.alias)&&r.disputed))
                throw new SiteError('Resolve conflicting project metrics before design approval.',409);
            }
            if (!verify(d.model).passed)
              throw new SiteError('Resolve failed scenarios before approval.', 409);
            await sql`UPDATE project_designs SET approved=now() WHERE project=${id} AND revision=${d.revision}`.execute(
              tx,
            );
            if (prototypes && args.refresh === true) {
              const { rebuildDrafts } = await import('@/lib/projects/refresh');
              const approved = await current(tx, p);
              if (!approved?.approved) throw stale();
              await rebuildDrafts(tx, p, approved, created);
            }
            break;
          }
          if (!d.approved || !prototypes) throw missing();
          if (action === 'refreshSite') {
            const target = z.object({
              site: uuid,
              siteVersion: number,
              draft: uuid,
              mode: z.enum(['adopt', 'refresh']),
            }).parse(args);
            if (!verify(d.model).passed)
              throw new SiteError('Resolve failed calculation checks before rebuilding.', 409);
            const { rebuildDrafts } = await import('@/lib/projects/refresh');
            await rebuildDrafts(tx, p, d, created, target);
            break;
          }
          if (action === 'build') {
            const { createWebsite } = await import('@/lib/dev/website-storage');
            const receipt = await createWebsite(
              user,
              d.model.name,
              d.model.objective,
              await dashboard(d.model, d.source),
              undefined,
              tx,
            );
            created.push({ site: receipt.site, revision: receipt.revision });
            await sql`INSERT INTO project_sites(site,project,revision,head,required) VALUES(${receipt.site},${id},${d.revision},${receipt.revision},true)`.execute(
              tx,
            );
            return receipt;
          }
          const site = uuid.parse(args.site);
          const {
            rows: [target],
          } = await sql<{
            head: string;
            subdomain: string;
            refresh_deck: boolean;
            report: { purpose?:import('@/lib/projects/deck').Purpose;passed: boolean; screens: { width: number; file: string }[] } | null;
          }>`SELECT x.head,s.subdomain,x.report,x.refresh_deck FROM project_sites x JOIN site_projects s ON x.site=s.id
 WHERE x.project=${id} AND x.site=${site} AND x.revision=${d.revision} AND x.required AND x.head=s.draft_revision AND s.owner_id=${user} AND NOT s.deleting`.execute(
            tx,
          );
          if (!target) throw stale();
          if (action === 'verify') {
            const { inspect } = await import('@/lib/projects/browser');
            const report = await inspect(user, d.model, site, target.head, target.subdomain);
            const screens = [];
            for (const v of report.screens) {
              const saved = await saveFile(
                tx,
                p,
                'Preview-' + v.width + '.jpg',
                v.jpeg,
                'Site ' + target.head,
                d.revision,
              );
              screens.push({ width: v.width, file: saved.id, digest:saved.digest, head:target.head, overflow: v.overflow });
            }
            const update =
              await sql`UPDATE project_sites SET report=${JSON.stringify({ ...report, screens, purpose:target.report?.purpose })}::jsonb WHERE site=${site} AND head=(SELECT draft_revision FROM site_projects WHERE id=${site}) RETURNING site`.execute(
                tx,
              );
            if (!update.rows.length) throw stale();
            if (report.passed && target.refresh_deck) {
              const { buildDeck } = await import('@/lib/projects/refresh');
              await buildDeck(tx, p, d, site, target.head, request.signal);
            }
            break;
          }
          if (action === 'deck' && target.report?.passed) {
            const { buildDeck } = await import('@/lib/projects/refresh');
            return buildDeck(tx, p, d, site, target.head, request.signal,z.enum(['pitch','review','solution','performance']).optional().parse(args.purpose));
          }
          throw missing();
        }
      }
    }).catch(async (error) => {
      if (created.length) {
        const { removeSiteRevision } = await import('@/lib/site-hosting/store');
        for (const item of created) {
          // If the connection dropped after commit, never remove a committed build.
          const exists =
            await sql`SELECT 1 FROM site_projects WHERE id=${item.site} AND (draft_revision=${item.revision} OR live_revision=${item.revision} OR revision_inventory::jsonb ? ${item.revision})`.execute(
              db,
            );
          if (!exists.rows.length) await removeSiteRevision(item.site, item.revision);
        }
      }
      throw error;
    });
    return json(result ?? { saved: true });
  } catch (e) {
    if (e instanceof SiteError || e instanceof PreviewError || e instanceof ApiError)
      return json({ error: e.message }, e.status);
    if (e instanceof ZodError) return json({ error: 'Check request fields and file size.' }, 400);
    return json({ error: 'Unable to complete project operation.' }, 503);
  }
}
export { handle as GET, handle as POST };
