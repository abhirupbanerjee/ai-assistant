const {readFileSync,mkdtempSync}=require('node:fs');
const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {Kysely,PostgresDialect,sql}=require('kysely');
const assert=require('node:assert/strict');
const socket=process.env.TASK_TEST_SOCKET;
assert.ok(socket?.startsWith('/'));
const schema='review_site_'+randomUUID().replaceAll('-','');
const pool=new Pool({host:socket,user:'pilot',port:5432,database:'postgres',options:'-c search_path='+schema});
const db=new Kysely({dialect:new PostgresDialect({pool})});
Object.assign(process.env,{DATA_DIR:mkdtempSync(socket+'/site-data-'),SITE_HOSTING_ENABLED:'true',SITE_SIGNING_SECRET:'x'.repeat(40),SITE_BASE_URL:'https://sites.test',NEXTAUTH_URL:'https://app.test'});
const dbmodule=require.resolve('../src/lib/db/kysely');
require.cache[dbmodule]={exports:{sql,getReadyDb:async()=>db,getDb:async()=>db}};
const {migrateProjectDelivery}=require('../src/lib/db/project-search-migration');
const {migrateProjects}=require('../src/lib/db/projects-migration');
const {migrateTaskRuns}=require('../src/lib/db/task-run-migration');
const {migrateSiteHosting,migrateSiteReleaseCoordination,migrateSiteStorageCheckpoint,migrateSiteRevisionInventory}=require('../src/lib/db/site-hosting-migration');
const {catalog}=require('../src/lib/dev/service');
const {reviews}=require('../src/lib/dev/reviews/service');
const {dashboard}=require('../src/lib/dev/reviews/prototype');
const {websiteAction}=require('../src/lib/dev/websites');
const {blank}=require('../src/lib/dev/reviews/model');
async function main(){
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
  await pool.query('CREATE TABLE IF NOT EXISTS agent(id text PRIMARY KEY,tool_allowlist jsonb)');
  for(const migrate of [migrateTaskRuns,migrateSiteHosting,migrateSiteReleaseCoordination,migrateSiteStorageCheckpoint,migrateSiteRevisionInventory,migrateProjects,migrateProjectDelivery])await migrate(db);
  await pool.query(`INSERT INTO organizations(id,name) VALUES(7,'Example');
    INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'a@test','user',7),(2,'b@test','user',7);
    INSERT INTO organization_memberships(user_id,organization_id) VALUES (1,7),(2,7);
    INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by) VALUES
      ('a','browser_task_start',1,'{"devEnabled":true,"devReviewsEnabled":true,"sitePrototypesEnabled":true,"devWebsitesEnabled":true,"devChangesEnabled":true}','test'),('b','site_project',1,'{}','test')`);
  const c=await catalog(db,1);
  assert.equal(c.prototypes,true);
  const id=randomUUID();
  const go=async(user,version,action,data={})=>reviews(db,user,{action,context:(await catalog(db,user)).context,id,version,request:randomUUID(),...data});
  const draft=blank('design','Example A');
  draft.scope='Fictional records only';draft.design.target='Standard report';draft.design.decision='A decision';
  draft.design.components.push({id:randomUUID(),name:'Inputs',location:'Example',owner:'Test user',responsibility:'Reconcile'});
  await go(1,1,'create',{track:'design'});
  await go(1,1,'save',{draft});
  await go(1,2,'assign',{reviewer:'b@test'});
  await go(1,3,'submit');
  await go(2,4,'approve',{track:'design',reason:'Reviewed'});
  const brief=await go(1,5,'brief');
  assert.equal(brief.revision,1);
  const {saved}=await websiteAction(db,1,{context:c.context,action:'create',approved:true,name:'Provider performance',brief:'Synthetic reconciliation scenario. No client data.',html:dashboard});
  const data={pin:{head:saved.revision,base:null,version:saved.version},target:{site:saved.site}};
  await go(1,5,'prototype',data);
  assert.equal((await go(1,6,'open')).body.prototype.outdated,false);
  assert.equal((await go(2,6,'open')).body.prototype,undefined);
  const site=(await pool.query('select stage,live_revision,approved_revision from site_projects')).rows[0];
  console.log('Private prototype created and linked',site);
  assert.equal(site.live_revision,null);
  await go(1,6,'revise',{reason:'Update definition'});
  assert.equal((await go(1,7,'open')).body.prototype.outdated,true);
  console.log('Owner isolation and stale design link passed');
  draft.tracks=['code','design'];
  await go(1,7,'save',{draft});
  await assert.rejects(go(1,8,'pin',data),{status:400});
  assert.equal((await go(2,8,'open')).body.source,undefined);
  assert.equal((await go(2,8,'open')).reviewer,2);
  await go(1,8,'assign');
  await go(1,9,'pin',data);
  for(const assignment of [{reviewer:'b@test'},{risk:'b@test'}]){
    await assert.rejects(go(1,10,'assign',assignment),{status:400});
  }
  await assert.rejects(go(2,10,'open'),{status:403});
  assert.equal((await go(1,10,'open')).body.source.target.site,saved.site);
  console.log('Passed shared design and private Site isolation in both assignment orders');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  try{await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}finally{await db.destroy();}
});
