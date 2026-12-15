import {createHash,randomUUID} from 'node:crypto';
import {sql,type Kysely} from 'kysely';
import type {DB} from '../db/db-types';
import {SiteError} from '../site-hosting/policy';
import {validateUrlIsPublic} from '../ssrf-guard';
import {checkedLoadPlan,loadDefaults} from './load-policy';

export async function authorizeLoad(db:Kysely<DB>,email:string,input:Record<string,unknown>,resolve=validateUrlIsPublic) {
  const {action,approvalId,approved}=input;
  const fields=['action','url','users','duration'];
  if (action==='run') fields.push('approvalId','approved');
  if ((action!=='review' && action!=='run') || Object.keys(input).some(k=>!fields.includes(k)) ||
      (action==='run' && (approved!==true || typeof approvalId!=='string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(approvalId)))) throw new SiteError('Review and confirm the test first.',400);

  // Only resolve approved destinations. Re-read both the role and saved policy after DNS.
  const policy=async (store:Kysely<DB>)=>{
    const {rows:[row]}=await sql<{actor:number;version:string;config_json:string}>`SELECT u.id actor,t.xmin::text AS version,t.config_json FROM users u CROSS JOIN tool_configs t
       WHERE u.email=${email} AND u.role IN ('admin','super_admin') AND t.tool_name='load_testing' AND t.is_enabled=1
       FOR SHARE OF u,t`.execute(store);
    if (!row) throw new SiteError('An administrator and enabled load testing are required.',403);
    const config={...loadDefaults,...JSON.parse(row.config_json)};
    const plan=checkedLoadPlan(config,input);
    if (!plan) throw new SiteError('Use a saved, exact HTTPS test target and whole numbers within the configured limits.',400);
    if (!config.apiToken && !process.env.K6_CLOUD_API_TOKEN) throw new SiteError('Configure k6 Cloud first.',400);
    return {...row,config,plan};
  };
  const initial=await policy(db);
  try {await resolve(initial.plan.url);} catch {throw new SiteError('The target must resolve to a public address.',400);}
  return db.transaction().execute(async trx=>{
    await sql`SELECT pg_advisory_xact_lock(72838,1)`.execute(trx);
    const {actor,version,config,plan}=await policy(trx);
    const fingerprint=createHash('sha256').update(JSON.stringify([actor,version,plan])).digest('hex');
    await sql`DELETE FROM load_test_approvals WHERE
      coalesce(authorized_at,created_at) < now() - interval '24 hours'
      OR (authorized_at IS NULL AND created_at < now() - interval '3 minutes')`.execute(trx);
    const {rows:[usage]}=await sql<{busy:boolean;used:number}>`SELECT
      bool_or(reserved_until>now()) busy,count(authorized_at)::int AS used FROM load_test_approvals`.execute(trx);
    if (usage.busy || usage.used>=config.rateLimitPerDay)
      throw new SiteError(usage.busy?'A run is reserved. Wait for its time window to end.':'Rolling 24-hour test limit reached.',429);
    const id=action==='run'?String(approvalId):randomUUID();
    if (action==='review') {
      await sql`INSERT INTO load_test_approvals(id,actor,fingerprint) VALUES(${id},${actor},${fingerprint})`.execute(trx);
    } else {
      const {rows}=await sql`UPDATE load_test_approvals SET authorized_at=now(),
          reserved_until=now()+(${plan.duration+120}::int * interval '1 second')
        WHERE id=${id} AND actor=${actor} AND fingerprint=${fingerprint} AND authorized_at IS NULL
          AND created_at>now()-interval '3 minutes' RETURNING id`.execute(trx);
      if (!rows.length) throw new SiteError('Approval expired, changed or already used. Review again.',409);
    }
    await sql`INSERT INTO task_operations(actor,target,operation,outcome)
      VALUES(${actor},${id},${action==='run'?'k6_authorize':'k6_review'},'completed')`.execute(trx);
    return {id,plan,config,action};
  });
}
