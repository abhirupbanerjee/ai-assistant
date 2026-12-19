import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { type Project, type Store, missing } from './context';
import { preparePackage } from './handover';
import { stale } from './store';
import { SiteError } from '../site-hosting/policy';
import { devAccess } from '../dev/service';
import { dispatch } from '../dev/changes';
import { hash } from '../artifact-preview/policy';
const contentTypes: Record<string, string> = {
  zip: 'application/zip',
  md: 'text/markdown',
  pdf: 'application/pdf',
  json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const destination = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('zip') }),
  z.object({
    kind: z.literal('github'),
    name: z.string().regex(/^[a-zA-Z0-9-]+\/[\w-][\w.-]{0,95}$/),
    repo: z.number().int().nonnegative().safe(),
    head: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .optional(),
  }),
  ...(['drive', 'onedrive'] as const).map((kind) =>
    z.object({
      kind: z.literal(kind),
      folder: z
        .string()
        .trim()
        .regex(/^[\w -]{1,80}$/),
      mode: z.enum(['zip', 'documents']),
    }),
  ),
]);
async function cloudAccount(db: Store, owner: number, kind: string) {
  const {
    rows: [account],
  } = await sql<{ id: string }>`SELECT a.id FROM users u JOIN user_connected_accounts a
    ON a.user_email=u.email AND a.provider=${kind === 'drive' ? 'google' : 'microsoft'}
    AND NOT a.revoked AND coalesce(a.access_token,'')<>'' WHERE u.id=${owner} LIMIT 1`.execute(db);
  if (!account) throw new SiteError('Connect this drive in Settings before reviewing the package.', 403);
  return String(account.id);
}
type UploadResult = { file: string; id?: string; error?: string };
export async function delivery(
  db: Store,
  p: Project,
  args: Record<string, unknown>,
  request: Request,
  scope: Awaited<ReturnType<typeof devAccess>> | undefined,
  headers: Record<string, string>,
  adapter?: { account: typeof cloudAccount; upload: (request: NextRequest) => Promise<Response> },
) {
  const dest = destination.parse(args.destination);
  if (dest.kind !== 'zip' && process.env['PROJECT_HANDOVER_' + dest.kind.toUpperCase()] !== 'true')
    throw new SiteError('This destination is not enabled.', 403);
  if (scope && scope.org !== p.org) throw missing();
  const { files, manifest, digest, bytes } = await preparePackage(db, p, args.selection, {
    dev: !!scope?.features.reviews,
    sites: !!scope?.websites,
  });
  if (dest.kind === 'github') {
    if (
      !scope?.github ||
      !scope.changes ||
      !(dest.repo
        ? scope.git &&
          dest.head &&
          process.env.DEV_GITHUB_REPOSITORIES?.split(',').some((s) => s.trim() === String(dest.repo))
        : scope.createOwners.includes(dest.name.split('/')[0]))
    )
      throw new SiteError(
        'Enable Dev changes and authorise the repository ID or creation owner in GitHub policy.',
        403,
      );
    if (bytes.length > 7 * 1024 * 1024 || files.size > 100)
      throw new SiteError('GitHub handover supports 7 MiB and 100 files. Select fewer files.', 413);
  }
  const githubJob = (id: string, previewOnly: boolean) => ({
    ...dest,
    step: 'handover',
    previewOnly,
    branch: 'project-' + id.replaceAll('-', '').slice(0, 20),
    digest,
    files: [...files].map(([path, b]) => ({ path, content: b.toString('base64') })),
  });
  const target = JSON.stringify(dest);
  const account = adapter?.account ?? cloudAccount;
  const cloud = dest.kind === 'drive' || dest.kind === 'onedrive';
  const identity = cloud ? await account(db, p.owner, dest.kind) : undefined;
  const fingerprint = hash(Buffer.from(JSON.stringify([digest, target, scope?.context, identity])));
  const retry = args.retry ? z.string().uuid().parse(args.retry) : undefined;
  let recovered: UploadResult[] = [];
  if (retry) {
    if (!cloud) throw stale();
    const {
      rows: [last],
    } = await sql<{ receipt: { results: UploadResult[] } }>`SELECT receipt FROM project_deliveries
      WHERE id=${retry} AND project=${p.id} AND actor=${p.owner} AND digest=${digest} AND destination=${target}
       AND state='incomplete' AND receipt->>'fingerprint'=${fingerprint}`.execute(db);
    if (!last) throw stale();
    recovered = last.receipt.results.filter((r) => !!r.id);
  }
  const approval = hash(Buffer.from(JSON.stringify([fingerprint, retry])));
  const filename = 'Project-v' + p.version + '-' + digest.slice(0, 12) + '.zip';
  const json = (data: unknown) => Response.json(data, { headers });
  if (args.action === 'packagePreview') {
    const ticket = randomUUID();
    const diff =
      dest.kind === 'github' && scope?.github
        ? await dispatch(scope.github, githubJob(ticket, true), randomUUID())
        : undefined;
    await sql`INSERT INTO project_deliveries(id,project,actor,digest,destination,state,receipt)
    VALUES(${ticket},${p.id},${p.owner},${digest},${target},'preview',${JSON.stringify({ approval })}::jsonb)`.execute(
      db,
    );
    return json({ ticket, manifest, digest, filename, bytes: bytes.length, destination: dest, diff });
  }
  if (args.approved !== true || args.digest !== digest) throw stale();
  const id = z.string().uuid().parse(args.ticket);
  const claim =
    await sql`UPDATE project_deliveries SET state='pending' WHERE id=${id} AND project=${p.id} AND actor=${p.owner}
   AND digest=${digest} AND destination=${target} AND state='preview' AND receipt->>'approval'=${approval}
   AND created>now()-interval '10 minutes' RETURNING id`.execute(db);
  if (!claim.rows.length) throw stale();
  const save = async (state: string, receipt: object) =>
    sql`UPDATE project_deliveries SET state=${state},receipt=${JSON.stringify(receipt)}::jsonb WHERE id=${id}`.execute(
      db,
    );
  const results: UploadResult[] = [...recovered];
  if (
    retry &&
    !(
      await sql`UPDATE project_deliveries SET state='resumed' WHERE id=${retry} AND state='incomplete' RETURNING id`.execute(
        db,
      )
    ).rows.length
  )
    throw stale();
  try {
    if (dest.kind === 'zip') {
      await save('prepared', { filename, bytes: bytes.length, sha256: hash(bytes) });
      return new Response(new Uint8Array(bytes), {
        headers: {
          ...headers,
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="' + filename + '"',
        },
      });
    }
    if (dest.kind === 'github') {
      const fresh = await devAccess(db, p.owner);
      if (!fresh.github || fresh.context !== scope?.context || !fresh.changes) throw stale();
      const receipt = await dispatch(fresh.github, githubJob(id, false), id);
      await save('confirmed', receipt);
      return json(receipt);
    }
    const upload =
      adapter?.upload ??
      (dest.kind === 'drive'
        ? (await import('@/app/api/drive/upload/route')).POST
        : (await import('@/app/api/onedrive/upload/route')).POST);
    const items =
      dest.mode === 'zip'
        ? [[filename, bytes] as const]
        : [...files].filter(([path]) => !path.startsWith('site/'));
    let uncertain = false;
    for (const [path, b] of items) {
      request.signal.throwIfAborted();
      const file = path.replaceAll('/', '-');
      if (recovered.some((r) => r.file === file)) continue;
      if ((await account(db, p.owner, dest.kind)) !== identity) throw stale();
      const response = await upload(
        new NextRequest(request.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file,
            mimeType: contentTypes[file.split('.').pop()!.toLowerCase()] || 'application/octet-stream',
            convertToGoogleFormat: false,
            conflictBehavior: 'fail',
            folderName: dest.folder,
            contentBase64: b.toString('base64'),
          }),
        }),
      );
      const data = await response.json();
      results.push(
        response.ok && data.fileId ? { file, id: data.fileId } : { file, error: data.code || 'Unconfirmed' },
      );
      await save('pending', { results });
      if (!response.ok || !data.fileId) {
        uncertain = ![400, 401, 403, 409, 413, 429].includes(response.status);
        break;
      }
    }
    const complete = items.length === results.length && results.every((r) => r.id);
    const state = complete ? 'acknowledged' : uncertain ? 'unconfirmed' : 'incomplete';
    await save(state, { results, fingerprint });
    return json({ complete, state, results, retry: state === 'incomplete' ? id : undefined });
  } catch (error) {
    await save('unconfirmed', { results });
    if (error instanceof SiteError) throw error;
    throw new SiteError('Delivery unconfirmed. Check the destination before retrying.', 409);
  }
}
