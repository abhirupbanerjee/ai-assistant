import AdmZip from 'adm-zip';
import { sql } from 'kysely';
import { z } from 'zod';
import { type Store, type Project, missing, authorize, actorScope } from './context';
import { current, getFile, stale } from './store';
import { hash } from '../artifact-preview/policy';
import { SiteError } from '../site-hosting/policy';
import { readSiteManifest, readSiteFile } from '../site-hosting/store';
import { verify } from './acceptance';
import { formula, type Solution } from './model';
import { integrated } from './flags';
import engine from '../../../public/solution-engine';

export const selection = z.object({
  site: z.string().uuid().optional(),
  revision: z.string().uuid().optional(),
  files: z.array(z.string().uuid()).max(25).default([]),
  design: z.boolean(),
  verified: z.boolean().default(false),
});
export type Selection = z.infer<typeof selection>;
export function documentation(s: Solution) {
  const escape = (value: unknown) =>
    String(value)
      .replace(/[\r\n|]/g, ' ')
      .replace(/</g, '&lt;');
  const page = (title: string, headers: string[], rows: unknown[][]) =>
    Buffer.from(
      [
        '# ' + escape(title),
        '',
        headers.join(' | '),
        headers.map(() => '---').join(' | '),
        ...rows.map((r) => r.map(escape).join(' | ')),
        '',
      ].join('\n'),
    );
  const report = verify(s);
  const app = engine(s);
  return new Map<string, Buffer>([
    [
      'docs/review-questions.md',
      page(
        'Unresolved questions',
        ['ID', 'Issue'],
        s.risks.map((risk, i) => [i + 1, risk]),
      ),
    ],
    [
      'docs/architecture.md',
      page(
        'Solution architecture',
        ['From', 'Interface', 'To', 'State'],
        s.flows.map((f) => [f.from, f.interface, f.to, f.state]),
      ),
    ],
    [
      'docs/design.md',
      page(
        'Solution design',
        ['Component', 'Name', 'Boundary'],
        s.components.map((c) => [c.id, c.name, c.boundary]),
      ),
    ],
    [
      'docs/roadmap.md',
      page(
        'Roadmap',
        ['Step', 'Milestone'],
        s.roadmap.map((r, i) => [i + 1, r]),
      ),
    ],
    [
      'docs/data-catalog.md',
      page(
        'Data catalogue',
        ['Field', 'Name', 'Dataset', 'Source', 'Unit', 'Mapping', 'Validation'],
        s.fields.map((f) => [
          f.id,
          f.name,
          f.dataset,
          s.datasets.find((d) => d.id === f.dataset)?.source,
          f.unit,
          f.mapping,
          f.validation,
        ]),
      ),
    ],
    [
      'docs/performance.md',
      page(
        'Performance and KPI architecture',
        ['ID', 'Measure', 'Calculation', 'Owner', 'Decision', s.periods.at(-1)!, 'Action'],
        [
          ...s.metrics.map((m) => [
            m.id,
            m.name,
            formula(m),
            m.owner,
            m.decision,
            app.format(app.calculate(m.id), m.unit),
            m.action,
          ]),
          ...(s.plannedMetrics || []).map((m) => [
            m.id,
            m.name,
            'Pending',
            m.owner,
            'Pending',
            'Unavailable',
            'Collect observations',
          ]),
        ],
      ),
    ],
    [
      'docs/ui.md',
      page(
        'User interface',
        ['View', 'Measures'],
        Array.from(new Set(s.metrics.map((m) => m.view)), (v) => [
          v,
          s.metrics
            .filter((m) => m.view === v)
            .map((m) => m.id)
            .join(', '),
        ]),
      ),
    ],
    [
      'docs/acceptance.md',
      page(
        'Acceptance tests',
        ['Test', 'Expected', 'Observed', 'Result'],
        report.checks.map((t) => [t.test, t.expected, t.actual, t.pass ? 'Pass' : 'Fail']),
      ),
    ],
  ]);
}

export function pack(files: Map<string, Buffer>, metadata: Record<string, unknown>) {
  const zip = new AdmZip();
  const seen = new Set<string>();
  let size = 0;
  function add(path: string, data: Buffer) {
    if (
      !/^[\w-][\w./ -]{0,239}$/.test(path) ||
      path.split('/').some((p) => !p || p.startsWith('.') || /[. ]$/.test(p)) ||
      seen.has(path.toLowerCase()) ||
      /\.(env|pem|key|sqlite3?|db|pfx|log)$/i.test(path) ||
      /-----BEGIN [\w ]*PRIVATE KEY-----|(?:ghp_|sk-proj-)[\w-]{20,}|https:\/\/preview--/i.test(
        data.toString('utf8'),
      )
    )
      throw new SiteError(
        'Check the export for unsafe paths, credentials, preview addresses or duplicate names.',
        400,
      );
    if ((size += data.length) > 24 * 1024 * 1024 || seen.size >= 250)
      throw new SiteError('Select fewer files. The package limit is 24 MiB and 250 paths.', 413);
    seen.add(path.toLowerCase());
    zip.addFile(path, data);
    zip.getEntry(path)!.header.time = new Date(2000, 0, 1);
    return { path, bytes: data.length, sha256: hash(data) };
  }
  const entries = [...files]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, data]) => add(path, data));
  const manifest = { ...metadata, entries };
  const raw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  add('manifest.json', raw);
  const bytes = zip.toBuffer();
  return { bytes, manifest, digest: hash(raw), files: new Map([...files, ['manifest.json', raw] as const]) };
}
export async function preparePackage(
  db: Store,
  p: Project,
  raw: unknown,
  access: { dev: boolean; sites: boolean },
) {
  const input = selection.parse(raw);
  if (!!input.site !== !!input.revision) throw stale();
  if (!input.site && !input.files.length && !input.design)
    throw new SiteError('Choose a source, design or file.', 400);
  const d = input.design && access.dev ? await current(db, p) : undefined;
  if (input.design && (!d || d.stale)) throw stale();
  if (input.verified && (!d?.approved || !verify(d.model).passed || !integrated())) throw stale();
  if (input.verified && d) {
    const active = await sql<{
      alias: string;
    }>`SELECT alias FROM project_active_terms WHERE project=${p.id} AND source=${d.workbook} AND body->'executable'->>'design'=${String(d.revision)}`.execute(
      db,
    );
    if (!d.model.metrics.every((m) => active.rows.some((r) => r.alias === m.id.toUpperCase())))
      throw new SiteError('Approve and reconcile every calculation before verified export.', 409);
  }
  const files = d ? documentation(d.model) : new Map<string, Buffer>();
  const sources = [];
  for (const id of input.files) {
    const file = await getFile(db, p, id);
    if (!/\.(xlsx|pptx|docx|md|pdf)$/i.test(file.name)) throw missing();
    const { rows } = await sql`SELECT 1 FROM current_project_files f WHERE project=${p.id} AND id=${id}
     AND (design_revision IS NULL OR design_revision=${d?.revision ?? null})`.execute(db);
    if (!rows.length) throw stale();
    if (
      input.verified &&
      !(
        await sql`SELECT 1 FROM project_file_reviews r WHERE r.file=${id} AND r.digest=${file.digest}
      AND r.report->>'head'=${input.revision ?? null} AND r.report->>'source'=${d?.digest ?? null}
      AND r.report->>'verified'='true' AND r.report->>'policy'='1'
      AND NOT EXISTS(SELECT 1 FROM project_file_reviews later CROSS JOIN LATERAL jsonb_array_elements(later.report->'results') item
        WHERE later.file=r.file AND later.id>r.id AND item->>'status' IN ('failed','blocked'))`.execute(db)
      ).rows.length
    )
      throw new SiteError(
        'Select a reviewed presentation and its verified Site revision, or use draft export.',
        409,
      );
    if (files.has('originals/' + file.name))
      throw new SiteError('Select only one version of each file.', 409);
    files.set('originals/' + file.name, file.data);
    sources.push({ name: file.name, revision: file.revision, digest: file.digest });
  }
  if (input.site) {
    if (!access.sites || !input.revision) throw missing();
    const {
      rows: [link],
    } = await sql<{
      verified: boolean;
    }>`SELECT (x.required AND x.head=s.draft_revision AND x.report->>'passed'='true' AND x.revision=${d?.revision ?? null}) verified
    FROM project_sites x JOIN site_projects s ON s.id=x.site WHERE x.project=${p.id} AND x.site=${input.site}
    AND s.owner_id=${p.owner} AND NOT s.deleting AND s.draft_revision=${input.revision}`.execute(db);
    if (!link || (input.verified && !link.verified)) throw stale();
    const manifest = await readSiteManifest(input.site, input.revision);
    for (const path of manifest.files)
      files.set('site/' + path, (await readSiteFile(input.site, input.revision, path)).content);
  }
  const status = input.verified ? 'Approved calculations' : 'Draft for review';
  files.set(
    'README.md',
    Buffer.from(
      [
        '# ' + p.name,
        '',
        status,
        'Project version ' + p.version,
        d ? 'Design revision ' + d.revision + ' · ' + d.digest : '',
        input.site
          ? 'Static source only. Hosted authentication, server data and collection endpoints are excluded. Serve site/ locally to inspect the front end.'
          : '',
        'Check manifest.json for the SHA-256 digest of each file. Review content before sharing.',
      ].join('\n\n'),
    ),
  );
  if ((await authorize(db, await actorScope(db, p.owner), p.id)).version !== p.version) throw stale();
  return pack(files, {
    project: p.name,
    version: p.version,
    status,
    design: d?.revision,
    source: d?.digest,
    site: input.site,
    revision: input.revision,
    sources,
  });
}
