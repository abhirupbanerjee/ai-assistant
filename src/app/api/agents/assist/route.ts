import { sql } from 'kysely';
import { endpoint } from '@/lib/agent-registry/http';
import { deny } from '@/lib/agent-registry/directory';
import { asSelection } from '@/lib/agent-registry/catalogue';
import { executeSelection } from '@/lib/agent-registry/execute';
import { activeOrganization } from '@/lib/active-membership';
import { getToolConfig } from '@/lib/db/compat';
import { getSiteProject } from '@/lib/db/compat/site-projects';
import { hostingConfig } from '@/lib/site-hosting/policy';
import { previewCheck } from '@/lib/site-hosting/checks';
import { readSiteManifest, readSiteFile } from '@/lib/site-hosting/store';
import { review } from '@/lib/dev/service';

export const POST = endpoint(async (db, user, input) => {
  const { surface, requestId } = input;
  if (
    (surface !== 'dev' && surface !== 'sites') ||
    typeof requestId !== 'string' ||
    !input.target ||
    typeof input.target !== 'object'
  )
    throw deny();
  const target = input.target as Record<string, unknown>;
  const org = await activeOrganization(db, user);
  const stale = () => deny('Access or revision changed. Reopen this project.');
  const selection = asSelection(input.selection);
  const scope = { user, surface } as const;
  if (surface === 'dev') {
    const read = async () => {
      if (typeof target.head !== 'string' || (target.site && typeof target.version !== 'number')) throw stale();
      const detail = await review(db, user, { ...target, action: 'file' });
      if (!('path' in detail) || detail.head !== target.head) throw stale();
      return detail;
    };
    const pin = await read();
    const check = async () => {
      await read();
    };
    // Only static review messages may leave Dev. Export names and source stay local.
    const findings = pin.review.map(({ side, line, message }) => ({
      side,
      line,
      message: message.startsWith('Export ') ? 'Removed export. Verify callers and replacements.' : message,
    }));
    const evidence = async () =>
      JSON.stringify({
        findings,
        beforeLines: pin.previous?.split('\n').length,
        afterLines: pin.current?.split('\n').length,
      });
    return executeSelection(db, {
      scope,
      requestId,
      selection,
      check,
      evidence,
      gitReview: target.site === undefined ? async () => {
        const project = await review(db, user, { ...target, path: undefined, action: 'review' });
        if (!('files' in project) || project.head !== pin.head || project.base !== pin.base) throw stale();
        return {
          head: project.head, base: project.base,
          changes: ['added','modified','deleted'].map(change => ({
            change, count: project.files.filter(file => file.change === change).length,
          })),
          checks: project.checks.items.map(check => check.status),
        };
      } : undefined,
      task: 'Assess the recorded observations on this pinned change. Cite sides and lines. Suggest tests. You cannot see source or run checks. If there are no findings, say so.',
    });
  }
  const read = async () => {
    hostingConfig();
    if (typeof target.id !== 'string' || !(await getToolConfig('site_project'))?.isEnabled) throw deny();
    const site = await getSiteProject(target.id, user);
    const linked = await sql<{
      allowed: boolean;
    }>`SELECT p.owner=${user} AND p.org IS NOT DISTINCT FROM ${org}::integer AS allowed
    FROM project_sites x JOIN private_projects p ON x.project=p.id WHERE x.site=${site.id}`.execute(db);
    if (linked.rows.length && (!linked.rows[0].allowed || process.env.PRIVATE_PROJECTS_ENABLED === 'false'))
      throw deny();
    if (
      site.deleting ||
      site.version !== target.version ||
      site.draft_revision !== target.revision ||
      !site.draft_revision ||
      org !== (await activeOrganization(db, user))
    )
      throw stale();
    return { ...site, revision: site.draft_revision };
  };
  const site = await read();
  const files = (await readSiteManifest(site.id, site.revision)).files;
  const live = site.live_revision;
  const previous = live ? (await readSiteManifest(site.id, live)).files : [];
  const changes: string[] = [];
  for (const path of new Set([...files, ...previous])) {
    if (!previous.includes(path)) changes.push('Added ' + path);
    else if (!files.includes(path)) changes.push('Removed ' + path);
    else if (
      live &&
      !Buffer.from((await readSiteFile(site.id, live, path)).content).equals(
        Buffer.from((await readSiteFile(site.id, site.revision, path)).content),
      )
    )
      changes.push('Modified ' + path);
  }
  const check = async () => {
    await read();
  };
  const evidence = async () =>
    JSON.stringify({
      stage: site.stage,
      preview: previewCheck(site, site.revision).status,
      changes,
      brief: site.brief.slice(0, 6000),
      plan: site.plan.slice(0, 7000),
      design: site.design.slice(0, 7000),
    });
  if (typeof input.task !== 'string' || input.task.length > 5000) throw deny();
  const result = await executeSelection(db, { scope, requestId, selection, check, evidence, task: input.task });
  return { ...result, changes };
});
