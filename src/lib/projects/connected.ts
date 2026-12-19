import { sql } from 'kysely';
import { z } from 'zod';
import { type Project, type Store } from './context';
import { active, bind, type Term } from './definitions';
import { current, stale } from './store';
import { verify } from './acceptance';
import engine from '../../../public/solution-engine';
import { SiteError, TEXT_SOURCE_EXTENSIONS, type SiteFiles } from '../site-hosting/policy';
import { readSiteFile, readSiteManifest } from '../site-hosting/store';
import { prepareHostedBuild } from '../site-hosting/assemble';
import { preview } from '../dev/website-storage';
import { updateOn } from '../db/compat/site-projects';
import { describe } from '../dev/review';

// Only explicitly selected, approved sector aggregates can leave the project.
// No evidence rows, entity data, document identifiers or arbitrary workbook code.
export async function projection(db: Store, p: Project, r: Term) {
  r=await active(db,p,r);
  const d = await current(db, p);
  const execution = r.body.executable;
  if (
    !d?.approved ||
    d.stale ||
    !execution ||
    d.revision !== execution.design ||
    d.workbook !== r.source ||
    !d.model.tests.some(t=>t.metric===execution.metric && t.entity==='Sector' && t.period===d.model.periods.at(-1)) ||
    !verify(d.model).passed
  )
    throw stale();
  const app = engine(d.model);
  const values = d.model.periods.map((period) => ({
    period,
    value: app.calculate(execution.metric, 'Sector', period),
  }));
  if (!values.some((v) => v.value !== null)) throw new SiteError('No verified observations.', 409);
  return { alias: r.alias, name: r.body.name, unit: r.body.unit, version: r.version, values };
}
type Projection = Awaited<ReturnType<typeof projection>>;
const script = 'project-metric.js';
const tag = '<script defer src="./project-metric.js"></script>';
export function attachMetric(files: SiteFiles, data: Projection, replacing = false) {
  const page = files['index.html'];
  if (
    typeof page !== 'string' ||
    !/<\/body\s*>/i.test(page) ||
    (!replacing && (Object.hasOwn(files, script) || page.includes(script))) ||
    (replacing && (!page.includes(tag) || !String(files[script]).startsWith('// Approved project metric\n')))
  )
    throw new SiteError('Check existing project widget files before connecting.', 409);
  const payload = JSON.stringify(data).replaceAll('<', '\\u003c');
  const code = `// Approved project metric
(()=>{
const metric=${payload};
const panel=document.createElement('details');
panel.id='project-metric';
const title=document.createElement('summary');
title.textContent=metric.alias+' · '+metric.name+' · Sector · v'+metric.version;
const period=document.createElement('select');
period.setAttribute('aria-label','Approved metric period');
const output=document.createElement('output');
for(const row of metric.values)period.add(new Option(row.period,row.period));
period.selectedIndex=metric.values.length-1;
function show(){
const row=metric.values[period.selectedIndex];
output.textContent=row.period+' · '+(row.value===null?'Missing data':row.value+' '+metric.unit);
}
period.addEventListener('change',show);
panel.append(title,period,output);
document.body.append(panel);
show();
})();`;
  if (describe({ path: script, head: '', base: null, current: code, previous: null }).redacted)
    throw new SiteError('Review possible credentials before connecting.', 409);
  return {
    ...files,
    'index.html': replacing ? page : page.replace(/<\/body\s*>/i, (end) => tag + end),
    [script]: code,
  };
}
export async function connect(
  db: Store,
  p: Project,
  args: Record<string, unknown>,
  created: { site: string; revision: string }[],
) {
  const site = z.string().uuid().parse(args.site);
  const s = await db
    .selectFrom('site_projects')
    .selectAll()
    .where('id', '=', site)
    .where('owner_id', '=', p.owner)
    .where('deleting', '=', false)
    .forUpdate()
    .executeTakeFirst();
  if (
    !s ||
    !s.draft_revision ||
    s.draft_revision !== args.draft ||
    s.version !== args.siteVersion ||
    s.stage !== 'preview' ||
    s.approved_revision ||
    s.live_revision
  )
    throw stale();
  const link = (
    await sql<{
      connected: boolean;
    }>`SELECT EXISTS(SELECT 1 FROM project_bindings WHERE kind='site' AND target=${site} AND project=${p.id}) connected
 FROM project_sites WHERE site=${site} AND project=${p.id} AND NOT required FOR UPDATE`.execute(db)
  ).rows[0];
  if (!link) throw stale();
  const r = await active(db, p, args);
  const data = await projection(db, p, r);
  const manifest = await readSiteManifest(site, s.draft_revision);
  if (manifest.login || manifest.collections.length)
    throw new SiteError('Connection requires a static, private preview.', 409);
  const files: SiteFiles = Object.create(null);
  for (const path of manifest.files) {
    const { content } = await readSiteFile(site, s.draft_revision, path);
    files[path] = TEXT_SOURCE_EXTENSIONS.test(path)
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content)
      : { base64: content.toString('base64') };
  }
  const build = prepareHostedBuild(s.name, { files: attachMetric(files, data, link.connected) });
  const patch = await preview(s, build, false);
  if (!patch.draft_revision) throw stale();
  created.push({ site, revision: patch.draft_revision });
  await updateOn(db, s, patch, 'build', 'Connected approved sector metric ' + r.alias + ' v' + r.version);
  await sql`DELETE FROM project_bindings WHERE project=${p.id} AND target=${site} AND kind='site'`.execute(
    db,
  );
  await bind(db, p, r, 'site', site, patch.draft_revision, {
    design: r.body.executable?.design,
    verified: false,
  });
}
export async function verifyConnection(db: Store, p: Project, args: Record<string, unknown>) {
  const r = await active(db, p, args);
  const site = z.string().uuid().parse(args.site);
  const target = (
    await sql<{ subdomain: string; revision: string }>`SELECT s.subdomain,b.revision FROM project_bindings b
 JOIN site_projects s ON s.id=b.target AND s.draft_revision=b.revision AND s.owner_id=${p.owner} AND NOT s.deleting
 WHERE b.project=${p.id} AND b.target=${site} AND b.kind='site' AND b.term=${r.term} AND b.version=${r.version}`.execute(
      db,
    )
  ).rows[0];
  if (!target || target.revision !== args.draft) throw stale();
  const data = await projection(db, p, r);
  const checks = data.values.map((v) => ({
    question: v.period,
    scope: '@project-metric',
    expected: [v.period + ' · ' + (v.value === null ? 'Missing data' : v.value + ' ' + data.unit)],
  }));
  const { inspectChecks } = await import('./browser');
  const report = await inspectChecks(p.owner, site, target.revision, target.subdomain, checks);
  if (
    !(
      await sql`UPDATE project_bindings SET details=details||${JSON.stringify({ verified: report.passed, checked: checks.length })}::jsonb WHERE kind='site' AND project=${p.id} AND target=${site} AND revision=(SELECT draft_revision FROM site_projects WHERE id=${site}) RETURNING target`.execute(
        db,
      )
    ).rows.length
  )
    throw stale();
}
