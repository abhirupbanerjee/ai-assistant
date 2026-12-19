import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Project, Store } from './context';
import { missing } from './context';
import { current, getFile, stale } from './store';
import { catalogue, designTerms, keyOf, affectedAliases, upstream, type Candidate } from './catalogue';
import { SiteError } from '../site-hosting/policy';
import { integrated } from './flags';
import { effortModes } from '../effort';

export { integrated } from './flags';
const uuid = z.string().uuid();
const ref = z.object({ term: uuid, version: z.number().int().positive() });
export type Term = Candidate &
  z.infer<typeof ref> & {
    state: string;
    stale: boolean;
    disputed: boolean;
    source: string;
    digest: string;
    source_revision: number;
    filename: string;
  };
type Binding = {
  kind: string;
  target: string;
  revision: string;
  term: string;
  version: number;
  alias: string;
  stale: boolean;
  details: Record<string, string>;
};
const fail = (message: string) => new SiteError(message, 409);
export async function terms(db: Store, id: string) {
  return (
    await sql<Term>`SELECT * FROM project_current_terms WHERE project=${id} ORDER BY alias,version`.execute(
      db,
    )
  ).rows;
}
export function lookup(rows: Term[], query: string) {
  const tokens = new Set(
    query
      .toUpperCase()
      .match(/[A-Z0-9_.-]+/g)
      ?.map((x) => x.replace(/\.$/, '')),
  );
  return rows
    .filter(
      (r) =>
        (tokens.has(r.alias) ||
          (r.body.name.length >= 5 && query.toLowerCase().includes(r.body.name.toLowerCase()))),
    )
    .slice(0, 10)
    .map((r) => ({
      term: r.term,
      version: r.version,
      kind:r.kind, alias: r.alias,
      name: r.body.name,
      unit: r.body.unit,
      status: r.disputed ? 'Conflict — ask for clarification' : r.stale ? 'Source changed' : r.state,
      rule: r.disputed || r.stale || r.state !== 'approved' ? undefined : r.body.rule,
      coverage: r.body.coverage.slice(0, 240),
      source: r.source,
      digest: r.digest,
      revision: r.source_revision,
      filename: r.filename,
      location: r.location,
    }));
}
export async function definitionContext(db: Store, p: Project, query: string) {
  if (!integrated()) return [];
  return lookup(
    (
      await sql<Term>`SELECT * FROM project_current_terms WHERE project=${p.id} AND (disputed OR state='approved' AND EXISTS(SELECT 1 FROM project_active_terms a WHERE a.project=project_current_terms.project AND a.term=project_current_terms.term AND a.version=project_current_terms.version)) ORDER BY alias,version`.execute(
        db,
      )
    ).rows,
    query,
  );
}

async function stage(
  db: Store,
  p: Project,
  items: Candidate[],
  file: { id: string; digest: string; revision: number },
) {
  const existing = await terms(db, p.id);
  const eligible=new Set((await sql<{term:string}>`SELECT term FROM project_active_terms WHERE project=${p.id}`.execute(db)).rows.map(r=>r.term));
  const pending = [];
  for (const item of items) {
    const previous = existing.filter((t) => t.alias === item.alias);
    if (previous.some((t) => t.source === file.id && t.location === item.location &&
      (t.state!=='approved'||eligible.has(t.term)||previous.some(v=>v.state!=='approved')))) continue;
    const id = previous[0]?.term || randomUUID();
    if (previous.some((t) => t.kind !== item.kind))
      throw fail('A code spans different definition types. Qualify the incoming code.');
    if(item.body.executable){
      const original=previous.find(r=>r.state==='approved');
      if(previous.length&&!original) throw fail('Approve the business definition before mapping.');
      if(original?.disputed)throw fail('Resolve the business rule conflict before mapping.');
      const business=original?.body.executable ? original.body.business : original && {
        version:original.version,source:original.source,digest:original.digest,location:original.location,
        rule:original.body.rule,inputs:upstream(original.body.inputs,original.body.columns)
      };
      if(business){
        item.body.business=business;
        item.body.inputs=[...new Set([...item.body.inputs,...business.inputs])];
      }
    }
    const state = previous.length ? 'conflict' : 'draft';
    const row = {
      ...item,
      term: id,
      version: 0,
      state,
      source: file.id,
      digest: file.digest,
      source_revision: file.revision,
    };
    pending.push(row);
    existing.push({ ...row, filename: '', stale: false, disputed: state === 'conflict' });
  }
  if (!pending.length) return;
  // Allocate under the project lock. Include dismissed history in version numbering.
  const records = JSON.stringify(pending);
  await sql`INSERT INTO project_terms(project,id,alias,kind)
 SELECT DISTINCT ${p.id}::uuid,term,alias,kind FROM jsonb_to_recordset(${records}::jsonb) AS i(term uuid,alias text,kind text)
 ON CONFLICT(project,alias) DO NOTHING`.execute(db);
  await sql`INSERT INTO project_term_versions(project,term,version,body,source,digest,source_revision,location,state)
 SELECT ${p.id}::uuid,t.id,coalesce((SELECT max(v.version) FROM project_term_versions v WHERE v.project=t.project AND v.term=t.id),0)
 + row_number() OVER(PARTITION BY t.id ORDER BY ord),i->'body',${file.id},${file.digest},${file.revision},i->>'location',i->>'state'
 FROM jsonb_array_elements(${records}::jsonb) WITH ORDINALITY a(i,ord)
 JOIN project_terms t ON t.project=${p.id} AND t.alias=i->>'alias'`.execute(db);
}

export async function inspectCatalogue(db:Store,p:Project,file:unknown){
 const f=await getFile(db,p,uuid.parse(file));
 if(!/\.xlsx$/i.test(f.name)) throw stale();
 const report:import('./catalogue').SheetReport[]=[];
 await catalogue(f.data,report);
 return {report,digest:f.digest};
}
export async function propose(db: Store, p: Project, args: Record<string, unknown>) {
  const d = args.design ? await current(db, p) : undefined;
  if (args.design && (!d?.approved || d.stale || d.revision !== args.design)) throw stale();
  const f = await getFile(db, p, d?.workbook ?? uuid.parse(args.file));
  if (
    !/\.xlsx$/i.test(f.name) ||
    !(await sql`SELECT 1 FROM current_project_files WHERE project=${p.id} AND id=${f.id}`.execute(db)).rows
      .length
  )
    throw stale();
  const items = d
    ? designTerms(d.model, d.revision)
    : await catalogue(f.data).catch((e) => {
        if (e instanceof SiteError) throw e;
        throw fail('Unable to read workbook.');
      });
  await stage(db, p, items, f);
}
export async function decide(db: Store, p: Project, args: Record<string, unknown>) {
  const rows = await terms(db, p.id);
  const choice = z.enum(['existing', 'separate', 'revise', 'approve']).parse(args.choice);
  const selected = z.array(ref).min(1).max(1500).parse(args.refs);
  if (choice !== 'approve' && selected.length !== 1) throw stale();
  const reason = z.string().trim().min(1).max(500).parse(args.reason);
  const ids = new Set<string>();
  for (const item of selected) {
    const row = rows.find((r) => r.term === item.term && r.version === item.version);
    if (!row || ids.has(row.term) || row.state === 'approved' || (choice !== 'existing' && row.stale))
      throw stale();
    ids.add(row.term);
    if (choice === 'approve' && (row.disputed || row.state !== 'draft'))
      throw fail('Resolve conflicting meanings before approval.');
    if (choice === 'separate') {
      const alias = keyOf(
        z
          .string()
          .trim()
          .regex(/^[a-zA-Z][\w.-]{0,63}$/)
          .parse(args.alias),
      );
      if (
        (await sql`SELECT 1 FROM project_terms WHERE project=${p.id} AND alias=${alias}`.execute(db)).rows
          .length
      )
        throw fail('Choose an unused alias.');
      await stage(db, p, [{ ...row, alias }], {
        id: row.source,
        digest: row.digest,
        revision: row.source_revision,
      });
    }
    if (choice === 'revise') {
      if (row.state !== 'conflict') throw stale();
      await sql`UPDATE project_term_versions SET state='dismissed',decision=${reason},actor=${p.owner},decided=now()
 WHERE project=${p.id} AND term=${row.term} AND state='draft'`.execute(db);
    }
    await sql`UPDATE project_term_versions SET state=${choice === 'approve' ? 'approved' : choice === 'revise' ? 'draft' : 'dismissed'},
 decision=${choice + ' · ' + reason},actor=${p.owner},decided=now() WHERE project=${p.id} AND term=${row.term} AND version=${row.version}`.execute(
      db,
    );
  }
  // Pin the entire approved batch after all its rows have changed state.
  if(choice==='approve')await sql`INSERT INTO project_term_inputs(project,term,version,dependency,dependency_version)
    SELECT v.project,v.term,v.version,u.term,u.version FROM project_current_terms v
    JOIN jsonb_to_recordset(${JSON.stringify(selected)}::jsonb) s(term uuid,version int) ON s.term=v.term AND s.version=v.version
    JOIN project_current_terms u ON u.project=v.project AND u.state='approved' AND v.body->'inputs' ? u.alias
    WHERE v.project=${p.id} AND u.term<>v.term ON CONFLICT DO NOTHING`.execute(db);
}

export async function impactReport(db: Store, p: Project, dev: boolean, sites: boolean) {
  const rows = await terms(db, p.id);
  for (const r of rows)
    if (
      r.state === 'approved' &&
      rows.some((x) => x.term === r.term && x.state === 'draft' && x.version > r.version)
    )
      r.disputed = true;
  // An input may have no outputs of its own. Compare approval times so a
  // dependent approved before the input changed still needs review, even
  // after every direct binding has been refreshed or expired.
  const history = (await sql<{ alias: string; approved: number; revised: boolean }>`
    SELECT t.alias, extract(epoch FROM max(v.decided))::float8 approved, count(*) > 1 revised
    FROM project_term_versions v JOIN project_terms t ON t.project=v.project AND t.id=v.term
    WHERE v.project=${p.id} AND v.state='approved' GROUP BY t.alias`.execute(db)).rows;
  const approvals = new Map(history.map(h => [h.alias, h]));
  const pending = rows.filter(r => {
    if (r.stale || r.disputed || r.state !== 'approved') return true;
    const current = approvals.get(r.alias);
    return upstream(r.body.inputs, r.body.columns).some(id => {
      const input = approvals.get(keyOf(id));
      return current && input?.revised && input.approved > current.approved;
    });
  });
  const affected = affectedAliases(rows, pending.map(r => r.alias));
  const bindings = (
    await sql<Binding>`SELECT b.*,t.alias,(a.term IS NULL
 OR (b.kind='artifact' AND NOT EXISTS(SELECT 1 FROM current_project_files f WHERE f.project=b.project AND f.id::text=b.target AND f.digest=b.revision))
 OR (b.kind='site' AND NOT EXISTS(SELECT 1 FROM site_projects s WHERE s.id=b.target AND s.draft_revision=b.revision AND NOT s.deleting))
 OR (b.kind='review' AND NOT EXISTS(SELECT 1 FROM dev_review_projects d WHERE d.id::text=b.target AND d.body->>'revision'=b.revision AND b.details->>'draft'=md5((d.body->'draft')::text)))
 OR (b.kind='monitor' AND NOT EXISTS(SELECT 1 FROM task_schedules s WHERE s.id::text=b.target AND s.revision=b.revision AND s.state='active'))
 ) AS stale FROM project_bindings b
 JOIN project_terms t ON t.id=b.term AND t.project=b.project
 LEFT JOIN project_active_terms a ON a.project=b.project AND a.term=b.term AND a.version=b.version
 WHERE b.project=${p.id}
 AND (b.kind!='chat' OR EXISTS(
   SELECT 1 FROM project_chats c JOIN threads h ON h.id=c.thread
   WHERE c.project=b.project AND h.id=b.details->>'thread' AND h.user_id=${p.owner}
   AND h.organization_id IS NOT DISTINCT FROM ${p.org}::int
   AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=h.id AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')
   AND (EXISTS(SELECT 1 FROM messages m WHERE m.id=b.target AND m.thread_id=h.id AND m.role='assistant')
     OR EXISTS(SELECT 1 FROM archived_messages m WHERE m.id=b.target AND m.thread_id=h.id AND m.role='assistant'))))
 AND (b.kind!='review' OR ${dev}) AND (b.kind!='site' OR ${sites})`.execute(db)
  ).rows;
  const artifacts = (
    await sql<{
      target: string;
      manifest: { definitions?: { term: string; version: number }[] };
    }>`SELECT o.filename AS target,x.manifest
 FROM project_output_sources x JOIN thread_outputs o ON x.output_id=o.id
 JOIN project_chats c ON c.project=x.project AND c.thread=o.thread_id JOIN threads t ON t.id=c.thread
 WHERE x.project=${p.id} AND t.user_id=${p.owner} AND t.organization_id IS NOT DISTINCT FROM ${p.org}::int
 AND (o.expires_at IS NULL OR o.expires_at>now()) AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=t.id AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')
 AND x.manifest ? 'definitions'`.execute(db)
  ).rows;
  for (const output of artifacts)
    for (const r of output.manifest.definitions ?? []) {
      const term = rows.find((v) => v.term === r.term && v.state === 'approved');
      bindings.push({
        target: output.target,
        kind: 'output',
        revision: '',
        term: r.term,
        version: r.version,
        alias: term?.alias || 'Unknown',
        stale: !term || term.version !== r.version || term.stale || term.disputed,
        details: {},
      });
    }
  if (dev) {
    const reviews = (
      await sql<{
        id: string;
        metric: string;
        title: string;
      }>`SELECT d.id,d.body->'draft'->'design'->>'metric' metric,d.body->'draft'->>'title' title FROM project_reviews x
 JOIN dev_review_projects d ON d.id=x.review WHERE x.project=${p.id} AND d.owner=${p.owner} AND d.org IS NOT DISTINCT FROM ${p.org}::int`.execute(
        db,
      )
    ).rows;
    for (const review of reviews) {
      const metric=keyOf(review.metric||'');
      const term=rows.find(r=>r.kind==='metric' && (r.alias===metric.split(/\s/)[0] || keyOf(r.body.name)===metric));
      const alias=term?.alias||metric;
      if (term && !bindings.some((b) => b.kind === 'review' && b.target === review.id))
        bindings.push({
          kind: 'review',
          target: review.id,
          term: term.term,
          version: term.version,
          revision: '',
          alias,
          stale: true,
          details: { name: (review.title || 'Dev review') + ' · Unverified · ' + review.metric },
        });
    }
  }
  // A stale output must not mark a newly regenerated sibling as stale.
  const impacted = new Set(affected);
  for (const b of bindings) if (b.stale) impacted.add(b.alias);
  return {
    rows,
    bindings: bindings.map((b) => ({ ...b, affected: b.stale || affected.has(b.alias) })),
    affected: [...impacted],
  };
}

export async function active(db: Store, p: Project, args: Record<string, unknown>) {
  const r = ref.parse(args);
  const term = (
    await sql<Term>`SELECT * FROM project_active_terms WHERE project=${p.id} AND term=${r.term} AND version=${r.version}`.execute(
      db,
    )
  ).rows[0];
  if (!term) throw stale();
  return term;
}
export async function bind(
  db: Store,
  p: Project,
  r: Term,
  kind: string,
  target: string,
  revision: string,
  details: Record<string, unknown> = {},
) {
  await sql`INSERT INTO project_bindings(project,term,version,kind,target,revision,details)
 VALUES(${p.id},${r.term},${r.version},${kind},${target},${revision},${JSON.stringify(details)}::jsonb)
 ON CONFLICT(project,kind,target,term) DO UPDATE SET version=excluded.version,revision=excluded.revision,details=excluded.details`.execute(
    db,
  );
}

export async function bindReview(db: Store, p: Project, args: Record<string, unknown>) {
  const term = await active(db, p, args);
  const target = uuid.parse(args.review);
  const review = (
    await sql<{
      revision: string;
      metric: string;
      mapping:{numerator?:string;denominator?:string;confirmation?:string};
      draft: string;
      version: number;
    }>`SELECT d.body->>'revision' revision,d.version,d.body->'draft'->'design' mapping,
 d.body->'draft'->'design'->>'metric' metric,md5((d.body->'draft')::text) draft FROM dev_review_projects d JOIN project_reviews x ON x.review=d.id
 WHERE d.id=${target} AND x.project=${p.id} AND d.owner=${p.owner} AND d.org IS NOT DISTINCT FROM ${p.org}::int FOR UPDATE OF d`.execute(
      db,
    )
  ).rows[0];
  if (!review || review.version !== args.reviewVersion) throw stale();
  const metric = keyOf(review.metric || '');
  if (
    term.kind !== 'metric' ||
    !(
      metric === term.alias ||
      metric === keyOf(term.body.name) ||
      metric === term.alias + ' · ' + keyOf(term.body.name)
    )
  )
    throw fail('The Dev metric and approved meaning differ. Reconcile the alias and name in Dev first.');
  const fields=term.body.executable?.fields;
  if(term.body.executable && (!fields || !fields.length || !review.mapping.confirmation?.trim()
    || keyOf(review.mapping.numerator||'')!==keyOf(fields[0])
    || keyOf(review.mapping.denominator||'')!==keyOf(fields[1]||'N/A')))
    throw fail('Use the approved field IDs in numerator and denominator (N/A for a single field) and record owner confirmation.');
  await sql`DELETE FROM project_bindings WHERE project=${p.id} AND kind='review' AND target=${target}`.execute(
    db,
  );
  await bind(db, p, term, 'review', target, review.revision, {
    draft: review.draft, mappingChecked:true,
    design: term.body.executable?.design,
  });
}

export async function guardReview(db: Store, id: string) {
  if (!integrated()) return;
  await sql`SELECT p.id FROM private_projects p JOIN project_reviews x ON x.project=p.id WHERE x.review=${id} ORDER BY p.id FOR SHARE OF p`.execute(
    db,
  );
  const invalid = await sql`SELECT 1 FROM project_reviews x JOIN dev_review_projects d ON x.review=d.id
 JOIN project_terms t ON t.project=x.project AND t.kind='metric' AND (t.alias=split_part(upper(trim(d.body->'draft'->'design'->>'metric')),' ',1)
 OR EXISTS(SELECT 1 FROM project_current_terms n WHERE n.term=t.id AND n.project=t.project
 AND upper(trim(n.body->>'name'))=upper(trim(d.body->'draft'->'design'->>'metric'))))
 WHERE d.id=${id} AND EXISTS(SELECT 1 FROM project_current_terms c WHERE c.term=t.id AND c.project=x.project)
 AND NOT EXISTS(SELECT 1 FROM project_bindings b WHERE b.project=x.project AND b.kind='review' AND b.target=d.id::text AND b.term=t.id)
 UNION ALL SELECT 1 FROM project_bindings b JOIN dev_review_projects d ON d.id::text=b.target
 LEFT JOIN project_active_terms t ON t.project=b.project AND t.term=b.term AND t.version=b.version
 WHERE b.kind='review' AND b.target=${id} AND (t.term IS NULL OR (t.body ? 'executable' AND b.details->>'mappingChecked' IS DISTINCT FROM 'true') OR b.revision IS DISTINCT FROM d.body->>'revision'
 OR b.details->>'draft' IS DISTINCT FROM md5((d.body->'draft')::text) OR
 (b.details ? 'design' AND b.details->>'design' IS DISTINCT FROM (SELECT max(revision)::text FROM project_designs WHERE project=b.project)))`.execute(
    db,
  );
  if (invalid.rows.length) throw fail('Reconcile and rebind the current project definition before approval.');
}

export async function defaults(db: Store, p: Project, args: Record<string, unknown>) {
  const model = z.string().max(180).parse(args.model);
  const effort = z.enum(effortModes).parse(args.effort);
  if (model && !(await (await import('../chat-models')).getChatModels()).some((m) => m.id === model))
    throw missing();
  await sql`UPDATE private_projects SET chat_defaults=${JSON.stringify({ model, effort })}::jsonb WHERE id=${p.id}`.execute(
    db,
  );
}
