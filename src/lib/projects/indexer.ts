import {reviewFile,saveReview} from './file-review';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { hash } from '../artifact-preview/policy';
import { enabled, extractLocal, type Store } from './context';
import { localEncoder, type Embedder } from './semantic';

type Job = {
  id: string;
  output_id: number | null;
  upload_id: number | null;
  file_id: string | null;
  attempts: number;
};
type Source = { filename: string; bytes: Buffer };
type Loader = (job: Job) => Promise<Source>;
export type Section = { page: number; pos: number; body: string; embedding?: number[] };
const pattern = /\.(xlsx|pptx|docx|txt|json|md|csv|pdf)$/i;
export function splitPages(pages: { pageNumber: number; text: string; blank?:boolean }[]) {
  const sections: Section[] = [];
  let partial = false;
  for (const p of pages) {
    if (!p.text.trim()) {
      if(!p.blank) partial = true;
      continue;
    }
    for (let pos = 0; pos < p.text.length; pos += 1950) {
      if (sections.length === 512) return { sections, partial: true };
      const body = p.text
        .slice(pos, pos + 2048)
        .replaceAll('\0', '')
        .trim();
      if (body) sections.push({ page: p.pageNumber, pos, body });
    }
  }
  return { sections, partial };
}
async function load(db: Store, j: Job): Promise<Source> {
  if (j.file_id) {
    const {
      rows: [f],
    } = await sql<{
      name: string;
      data: Buffer;
      digest: string;
    }>`SELECT name,data,digest FROM project_files WHERE id=${j.file_id}`.execute(db);
    if (!f || hash(f.data) !== f.digest) throw Error('File changed');
    return { bytes: f.data, filename: f.name };
  }
  const output = !!j.output_id;
  const {
    rows: [row],
  } = await sql<{
    owner: number;
    thread: string;
    filename: string;
  }>`SELECT t.user_id AS owner,t.id AS thread,x.filename FROM ${sql.table(output ? 'thread_outputs' : 'thread_uploads')} x
 JOIN threads t ON t.id=x.thread_id WHERE x.id=${j.output_id ?? j.upload_id}
 AND NOT EXISTS(SELECT 1 FROM thread_source_policies p WHERE p.thread_id=t.id AND p.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')`.execute(
    db,
  );
  if (!row) throw Error('Source unavailable');
  const { resolveSource } = await import('../artifact-preview/source');
  const src = await resolveSource(
    row.owner,
    output ? 'output' : 'upload',
    String(j.output_id ?? j.upload_id),
  );
  if (src.row.thread_id !== row.thread || src.row.filename !== row.filename) throw Error('Source changed');
  return { filename: row.filename, bytes: src.bytes };
}
export async function processIndex(db: Store, loader: Loader = (j) => load(db, j), encoder = localEncoder()) {
  if (!enabled()) return false;
  const lease = randomUUID();
  const {
    rows: [j],
  } = await sql<Job>`WITH next AS (
 SELECT id FROM project_index_jobs WHERE state IN ('queued','running') AND available<=now()
 ORDER BY available,id FOR UPDATE SKIP LOCKED LIMIT 1)
 UPDATE project_index_jobs j SET lease=${lease},state='running',available=now()+interval '5 minutes',
 updated=now(),attempts=attempts+1 FROM next WHERE j.id=next.id RETURNING j.*`.execute(db);
  if (!j) return false;
  try {
    const { bytes, filename } = await loader(j);
    if (!pattern.test(filename) || bytes.length > 16 * 1024 * 1024 || !bytes.length)
      throw Error('Invalid input');
    const digest = hash(bytes);
    const pages = await extractLocal(bytes, filename);
    const { sections, partial } = splitPages(pages);
    if(j.file_id && /\.(pptx|xlsx|docx|pdf|md)$/i.test(filename)){
      const review=reviewFile(filename,bytes,pages);
      await saveReview(db,j.file_id,review);
    }
    if (!sections.length) throw Error('No extractable text');
    const model = await encode(sections, encoder);
    await db.transaction().execute(async (tx) => {
      const claim =
        await sql`UPDATE project_index_jobs SET state=${partial ? 'partial' : 'ready'},digest=${digest},pages=${pages.length},
 model=${model},updated=now(),lease=null WHERE id=${j.id} AND lease=${lease} RETURNING id`.execute(tx);
      if (!claim.rows.length) return;
      await sql`DELETE FROM project_index_sections WHERE job=${j.id}`.execute(tx);
      await sql`INSERT INTO project_index_sections(job,page,pos,body,embedding)
 SELECT ${j.id},page,pos,body,embedding FROM jsonb_to_recordset(${JSON.stringify(sections)}::jsonb) AS s(page int,pos int,body text,embedding real[])`.execute(
        tx,
      );
    });
  } catch {
    // Never log file paths, text, or parser diagnostics. Automatic retry covers
    // output registration racing the final filesystem write.
    await sql`UPDATE project_index_jobs SET state=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
 available=now()+interval '30 seconds'*attempts,updated=now(),lease=null WHERE id=${j.id} AND lease=${lease}`.execute(
      db,
    );
  }
  return true;
}
async function encode(sections: Section[], encoder?: Embedder) {
  if (!encoder) return null;
  try {
    for (let i = 0; i < sections.length; i += 8) {
      const batch = sections.slice(i, i + 8);
      const vectors = await encoder.encode(batch.map((s) => s.body));
      for (const [k, s] of batch.entries()) {
        const v = vectors[k];
        if (!v?.length || v.length > 4096 || !v.every(Number.isFinite) || !v.some(Boolean))
          throw Error('Invalid vector');
        s.embedding = v;
      }
    }
    return encoder.model;
  } catch {
    for (const s of sections) delete s.embedding;
    return null;
  }
}
export async function maintainIndex(db: Store) {
  await sql`DELETE FROM project_index_jobs j USING thread_outputs o WHERE o.id=j.output_id AND o.expires_at<=now()`.execute(
    db,
  );
  // A configured local encoder can be enabled after the initial migration.
  const encoder = localEncoder();
  if (encoder)
    await sql`UPDATE project_index_jobs SET state='queued',attempts=0,available=now() WHERE id IN
 (SELECT id FROM project_index_jobs WHERE state IN ('ready','partial') AND model IS DISTINCT FROM ${encoder.model} AND updated<now()-interval '1 hour' LIMIT 200)`.execute(
      db,
    );
}
export function startProjectIndex(db: Store) {
  let stop = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    maintenance = 0;
  async function tick() {
    if (stop) return;
    let busy = false;
    try {
      if (Date.now() >= maintenance) {
        await maintainIndex(db);
        maintenance = Date.now() + 60000;
      }
      if (enabled()) busy = await processIndex(db);
    } catch {
      console.warn('[Projects] Background indexing unavailable');
    }
    if (!stop) {
      timer = setTimeout(tick, busy ? 75 : 5000);
      timer.unref();
    }
  }
  timer = setTimeout(tick, 1000);
  timer.unref();
  return () => {
    stop = true;
    clearTimeout(timer);
  };
}
