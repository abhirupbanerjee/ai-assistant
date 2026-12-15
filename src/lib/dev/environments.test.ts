import { TOOLS } from '../../../services/github-connector/src/tools';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync,spawn } from 'node:child_process';
import { createHmac,randomUUID } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kysely,PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { migrateTaskRuns } from '../db/task-run-migration';
import { migrateSiteHosting,migrateSiteReleaseCoordination } from '../db/site-hosting-migration';
import { saveSiteBuild } from '../site-hosting/store';
import { agentControl,cloudCheck,desktopControl,environments } from './environments';

const socket=process.env.TASK_TEST_SOCKET;
test('Dev desktop isolation and separately approved pinned cloud checks',
  {skip:!socket && 'Requires a disposable PostgreSQL socket'},async t=>{
    assert.ok(socket?.startsWith('/'));
    const schema='environments_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    const dir=await mkdtemp(join(tmpdir(),'dev-sandbox-'));
    const env={...process.env};
    const original=globalThis.fetch;
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{
      globalThis.fetch=original;
      process.env=env;
      try {await pool.query('DROP SCHEMA '+schema+' CASCADE');}
      finally {await db.destroy();await rm(dir,{recursive:true,force:true});}
    });
    Object.assign(process.env,{DATA_DIR:dir,SITE_HOSTING_ENABLED:'true',SITE_SIGNING_SECRET:'x'.repeat(40),
      NEXTAUTH_URL:'https://app.test',SITE_BASE_URL:'https://sites.test',DEV_SANDBOX_URL:'https://sandbox.test',
      DEV_SANDBOX_SECRET:'s'.repeat(40)});
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS agent (id text PRIMARY KEY,tool_allowlist jsonb)');
    await migrateSiteHosting(db);
    await migrateSiteReleaseCoordination(db);
    await migrateTaskRuns(db);
    await migrateTaskRuns(db);
    await pool.query(`INSERT INTO organizations(id,name) VALUES(7,'Test'),(8,'Other');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'owner@test','user',7),(2,'other@test','user',8);
      INSERT INTO organization_memberships(user_id,organization_id) VALUES(1,7),(2,8);
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by) VALUES
        ('a','browser_task_start',1,'{"devEnabled":true}','test'),('s','site_project',1,'{}','test');`);
    const start=await environments(db,1);
    assert.ok(!start.desktop && !start.cloud);
    await assert.rejects(desktopControl(db,1,{action:'start',context:start.context}));
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devDesktopEnabled":true,"desktopOrganizations":"7"}' WHERE id='a'`);
    assert.ok((await environments(db,1)).desktop);
    const excluded=await environments(db,2);
    assert.equal(excluded.desktop,false);
    await assert.rejects(desktopControl(db,2,{action:'start',context:excluded.context}));
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devDesktopEnabled":true,"devSandboxEnabled":true}' WHERE id='a'`);
    const {context}=await environments(db,1);
    const other=await environments(db,2);
    const begin=await desktopControl(db,1,{action:'start',context});
    assert.ok('code' in begin && begin.code);
    const [first,second]=await Promise.allSettled([agentControl(db,begin.code,{action:'pair'}),agentControl(db,begin.code,{action:'pair'})]);
    assert.notEqual(first.status,second.status);
    const one=first.status==='fulfilled'?first:second;
    assert.ok(one.status==='fulfilled' && 'token' in one.value && one.value.token);
    const {token,confirmation}=one.value;
    const {session}=await environments(db,1);
    assert.ok(session);
    const id=session.id;
    assert.equal((await environments(db,2)).session,null);
    await assert.rejects(desktopControl(db,2,{context:other.context,id,action:'confirm',confirmation}));
    await assert.rejects(desktopControl(db,1,{context,id,action:'request'}));
    await assert.rejects(desktopControl(db,1,{context,id,action:'confirm',confirmation:'invalid'}));
    await desktopControl(db,1,{context,id,action:'confirm',confirmation});
    await assert.rejects(desktopControl(db,1,{context,id,action:'request',path:'/tmp/source.ts'}));
    await desktopControl(db,1,{context,id,action:'request'});
    const pending=await agentControl(db,token,{action:'poll'});
    assert.ok('job' in pending && pending.job);
    const job=pending.job;
    await assert.rejects(agentControl(db,token,{action:'finish',job,status:'passed'}));
    const grant=await agentControl(db,token,{action:'claim',job});
    assert.ok('changes' in grant && !grant.changes);
    await assert.rejects(agentControl(db,token,{action:'authorize',job}));
    await assert.rejects(agentControl(db,token,{action:'claim',job}));
    await assert.rejects(agentControl(db,token,{action:'finish',job,status:'passed',source:'x'}));
    await agentControl(db,token,{action:'finish',job,status:'passed'});
    await assert.rejects(agentControl(db,token,{action:'finish',job,status:'passed'}));
    assert.equal((await environments(db,1)).session?.result,'passed');
    const raw=JSON.stringify((await pool.query('SELECT * FROM dev_desktop_sessions')).rows);
    assert.ok(!raw.includes(begin.code) && !raw.includes(token));
    await desktopControl(db,1,{context,id,action:'request'});
    await pool.query("UPDATE dev_desktop_sessions SET deadline=now()-interval '1 second'");
    assert.equal((await environments(db,1)).session?.result,'expired');
    await desktopControl(db,1,{context,id,action:'disconnect'});
    await assert.rejects(agentControl(db,token,{action:'poll'}));

    const site=randomUUID();
    const draft=await saveSiteBuild(site,{files:{'index.html':'<main>Example</main>','app.js':'const item = 42;',
      'protected.js':'const token="masked";'}});
    await pool.query(`INSERT INTO site_projects(id,owner_id,name,brief,subdomain,stage,draft_revision)
      VALUES ($1,1,'News','private','news','preview',$2)`,[site,draft.revision]);
    const input={context,site,head:draft.revision,base:null,path:'app.js',approved:true,action:'cloud'};
    const sample='import unittest\nclass T(unittest.TestCase):\n def test_value(self): self.assertEqual(2+2,4)';
    let sent=0;
    let wrongRunner=true;
    const python=process.env.DEV_TEST_PYTHON;
    let port=0;
    const cert=join(dir,'test.crt');
    if (python) {
      execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=sandbox.test',
        '-addext','subjectAltName=DNS:sandbox.test','-keyout',join(dir,'test.key'),'-out',cert],{stdio:'ignore'});
      const proc=spawn(python,['-B','-c',`import ssl,runner,os
s=runner.Runner(('127.0.0.1',0),runner.Handler)
s.secret=b's'*40
s.tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
s.tls.load_cert_chain(os.environ['CERT'],os.environ['KEY'])
print(s.server_port,flush=True)
s.serve_forever()`],{cwd:'services/dev-environments',env:{DEV_PYTHON_JOBS:'1',NODE_ENV:process.env.NODE_ENV,CERT:cert,KEY:join(dir,'test.key')}});
      t.after(()=>{proc.kill();});
      const [line]=await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw Error('TLS fixture stopped');})]);
      port=Number(String(line));
    }
    globalThis.fetch=async(url,init)=>{
      if (String(url)==='http://github-connector:8091/dev-review') {
        const file=JSON.parse(String(init?.body));
        assert.equal(file.repo,4);
        return Response.json({path:file.path,current:'x=1',previous:null,base:null,head:'a'.repeat(40)});
      }
      assert.ok(String(url).startsWith('https://sandbox.test/v1/'));
      assert.equal(init?.redirect,'error');
      if (init?.body) {
        sent++;
        const payload=JSON.parse(String(init.body));
        if (payload.operation) {
          assert.equal(payload.language,'py');
          assert.equal(payload.source,sample);
        } else {
          assert.deepEqual(Object.keys(payload).sort(),['boot','id','language','source','until']);
          assert.equal(payload.source,'const item = 42;');
        }
        assert.equal(new Headers(init.headers).get('x-dev-signature'),createHmac('sha256','s'.repeat(40)).update(String(init.body)).digest('hex'));
      }
      const challenge=new Headers(init?.headers).get('x-dev-challenge');
      const boot='a'.repeat(48);
      if (wrongRunner) return Response.json({boot,proof:'0'.repeat(64)});
      if (!port) return Response.json(init?.body?{id:JSON.parse(String(init.body)).id,status:'passed'}:
        {boot,pythonJobs:true,proof:createHmac('sha256','s'.repeat(40)).update('dev-boot/'+challenge+'/'+boot).digest('hex')});
      return new Promise<Response>((resolve,reject)=>{
        const req=httpsRequest({hostname:'127.0.0.1',port,servername:'sandbox.test',ca:readFileSync(cert),path:new URL(String(url)).pathname,
          headers:init?.headers as Record<string,string>,method:init?.method,agent:false,signal:init?.signal ?? undefined},
        res=>{
          let body='';
          res.on('data',chunk=>body+=chunk);
          res.on('end',()=>resolve(new Response(body,{status:res.statusCode})));
        });
        req.on('error',reject);
        req.end(init?.body || undefined);
      });
    };
    for (const patch of [{approved:false},{head:randomUUID()},{path:'protected.js'},{source:'local bytes'},{id},{repo:3}])
      await assert.rejects(cloudCheck(db,1,{...input,...patch}));
    await assert.rejects(cloudCheck(db,2,{...input,context:other.context}));
    await assert.rejects(cloudCheck(db,1,input),/Runner identity/);
    wrongRunner=false;
    assert.equal(sent,0);
    assert.equal((await cloudCheck(db,1,input)).status,'passed');
    assert.equal(sent,1);
    assert.equal((await pool.query('SELECT * FROM dev_cloud_leases')).rows.length,0);
    assert.doesNotMatch(JSON.stringify((await pool.query('SELECT * FROM task_operations')).rows),/app\.js|const item|masked/);
    // Website Projects only accept static files. Use an authorized repository
    // fixture for the Python module and a real TLS runner for the job.
    process.env.CONNECTOR_HMAC_SECRET='y'.repeat(40);
    await pool.query(`INSERT INTO categories(id,name,slug,created_by,organization_id) VALUES(9,'Test','test','fixture',7);
      INSERT INTO user_subscriptions(user_id,category_id,subscribed_by) VALUES (1,9,'test');
      INSERT INTO user_connected_accounts(id,user_email,provider,access_token,scopes) VALUES ('account','owner@test','github','dummy','[]')`);
    await pool.query(`INSERT INTO function_api_configs(id,name,base_url,auth_type,auth_credentials,tools_schema,endpoint_mappings,created_by)
      VALUES('gh','GitHub Connector','http://github-connector:8091','bearer','mock',$1,'{}','fixture')`,
      [JSON.stringify(TOOLS.map(tool=>({function:{name:tool.name}})))]);
    await pool.query("INSERT INTO function_api_categories(api_id,category_id) VALUES ('gh',9)");
    const py={context:(await environments(db,1)).context,action:'cloud',repo:4,page:1,head:'a'.repeat(40),
      base:null,approved:true,path:'case.py',draft:sample,operation:'test'};
    await assert.rejects(cloudCheck(db,1,py));
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devDesktopEnabled":true,"devSandboxEnabled":true,"devChangesEnabled":true}' WHERE id='a'`);
    py.context=(await environments(db,1)).context;
    for (const patch of [{approved:false},{operation:'shell'},{path:'app.js'},{draft:'token="masked"'}])
      await assert.rejects(cloudCheck(db,1,{...py,...patch}));
    assert.equal((await cloudCheck(db,1,py)).status,'passed');
    assert.equal((await cloudCheck(db,1,{...py,operation:'build'})).status,'passed');
    assert.equal(sent,3);
    const fresh=await desktopControl(db,1,{context:py.context,action:'start'});
    assert.ok('code' in fresh && fresh.code);
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true}' WHERE id='a'`);
    await assert.rejects(agentControl(db,fresh.code,{action:'pair'}));
    await assert.rejects(cloudCheck(db,1,input));
  });
