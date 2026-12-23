// TASK_TEST_SOCKET must point at a disposable PostgreSQL cluster. Run with node -r tsx/cjs.
const assert = require('node:assert/strict');
const {readFileSync,existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} = require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {randomUUID} = require('node:crypto');
const {Pool,types} = require('pg');
types.setTypeParser(1184,value=>value);
types.setTypeParser(1114,value=>value);
const {Kysely,PostgresDialect} = require('kysely');
const {chromium} = require('playwright');
const {build} = require('esbuild');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const {migrateChatRetention} = require('../src/lib/chat-retention');
const {migrateRetentionCleanup} = require('../src/lib/db/retention-cleanup-migration');
const {migrateBrowserSessions} = require('../src/lib/db/browser-migration');
const {migrateTaskRuns} = require('../src/lib/db/task-run-migration');
const {startCleanupWorker} = require('../src/lib/retention-cleanup');
const {defaults} = require('../src/lib/retention-policy');

async function check() {
  const host=process.env.TASK_TEST_SOCKET;
  assert.ok(host?.startsWith('/'),'A disposable PostgreSQL socket is required');
  const schema='cleanup_ui_'+randomUUID().replaceAll('-','');
  const pool=new Pool({host,port:5432,user:'pilot',database:'postgres',options:'-c search_path='+schema});
  const db=new Kysely({dialect:new PostgresDialect({pool})});
  const query=async sql=>(await pool.query(sql)).rows;
  await query('CREATE SCHEMA '+schema);
  const data=mkdtempSync(join(tmpdir(),'cleanup-files-'));
  process.env.DATA_DIR=data;
  let browser,stop;
  try {
    await query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await migrateTaskRuns(db);
    await migrateBrowserSessions(db);
    await migrateChatRetention(db);
    await migrateRetentionCleanup(db);
    await query(`
      CREATE TABLE project_chats(thread text PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE);
      INSERT INTO organizations(id,name) VALUES (1,'Alpha'),(2,'Beta');
      INSERT INTO users(id,email,role,active_organization_id) VALUES
        (1,'tester@test','super_admin',1),(2,'org@test','user',1),(3,'member@test','user',1);
      INSERT INTO organization_memberships(organization_id,user_id,role) VALUES(1,2,'org_admin'),(1,3,'member');
      INSERT INTO categories(id,organization_id,name,slug,created_by) VALUES(1,1,'Review','review','tester@test');
      INSERT INTO threads(id,title,user_id,organization_id,created_at,updated_at,is_pinned)
        SELECT 'item-'||i,'private chat title',3,1,now()-interval '200 days',now()-interval '200 days',CASE WHEN i=3 THEN 0 ELSE 1 END
        FROM generate_series(1,3) i;
      INSERT INTO thread_categories(thread_id,category_id) SELECT id,1 FROM threads;
    `);
    await pool.query(`INSERT INTO chat_retention_policies(scope,organization_id,rules,grace_until,next_check)
      VALUES (1,1,$1,now()+interval '7 days',now()+interval '8 days')`,[{...defaults,enabled:true,protectPinned:false}]);
    const saved=await query('SELECT * FROM chat_retention_policies');
    const stub=(path,exports)=>{
      const id=require.resolve(path);
      require.cache[id]={id,filename:id,loaded:true,exports};
    };
    let user=1;
    stub('../src/lib/db/kysely',{getReadyDb:async()=>db,getDb:async()=>db,transaction:fn=>db.transaction().execute(fn)});
    // Use real temporary uploads, ephemeral CSVs and database metadata.
    // Keep provider calls local and simulate a vector backend that silently fails once.
    let failVector=true;
    const collections=new Set(['uploads-item-3','uploads-item-1']);
    stub('../src/lib/vector-store',{getVectorStore:async()=>({
      collectionExists:async name=>collections.has(name),
      deleteCollection:async name=>{if (!failVector) collections.delete(name);},
    })});
    for(const mod of ['openai','document-extractor','users','upload-processing','redis','db/compat/config','db/compat/threads'])
      stub('../src/lib/'+mod,{});
    stub('../src/lib/db/compat',require('../src/lib/db/compat/upload-documents'));
    const {cleanupRemovedThreads}=require('../src/lib/threads');
    const {getThreadUploadsDir}=require('../src/lib/storage');
    for(const id of ['item-1','item-3']) {
      const dir=getThreadUploadsDir('member@test',id);
      assert.ok(dir.startsWith(data+'/'));
      mkdirSync(dir,{recursive:true});
      await pool.query("INSERT INTO upload_documents(id,upload_id,thread_id,user_id,filename,content_hash) VALUES($1,1,$1,'member@test','sample.csv','test')",[id]);
      writeFileSync(join(dir,'sample.csv'),'name\nSample');
      await pool.query('INSERT INTO data_csv_configs(id,name,file_path,created_by) VALUES ($1,$2,$3,$4)',
        [id,'__thread_'+id+'_sample',join(dir,'sample.csv'),'member@test']);
    }
    stub('../src/app/api/browser-sessions/_helpers',{
      ...require('../src/lib/http-origin'),requireDbUserId:async()=>user,ApiError:class extends Error{},
    });
    const settings=require('../src/app/api/admin/settings/chat-retention/route');
    const cleanup=require('../src/app/api/admin/settings/chat-retention/cleanup/route');
    const origin='https://retention.test';
    const endpoint='/api/admin/settings/chat-retention';
    const send=(body,headers={})=>cleanup.POST(new Request(origin+endpoint+'/cleanup',{
      method:'POST',headers:{host:'retention.test',origin,'content-type':'application/json',...headers},body:JSON.stringify(body),
    }));
    process.env.CHAT_RETENTION_CLEANUP_ENABLED='true';
    process.env.CHAT_RETENTION_EARLY_CLEANUP_ENABLED='true';
    const early={action:'preview',scope:1,mode:'early'};
    for (const headers of [{origin:''},{origin:'https://other.test'},{'x-workspace-slug':'alpha'},{'x-agent-bot-api-key':'dummy'}])
      assert.equal((await send(early,headers)).status,403);
    assert.equal((await send({...early,ids:['item-1']})).status,400);
    assert.equal((await send({...early,scope:0})).status,400);
    user=3;
    assert.equal((await send({...early,mode:'normal'})).status,403);
    user=2;
    assert.equal((await send(early)).status,403);
    assert.equal((await send({...early,mode:'normal',scope:2})).status,403);
    const blocked=await send({...early,mode:'normal'});
    assert.match(blocked.headers.get('cache-control'),/no-store/);
    assert.equal((await blocked.json()).allowEarly,false);
    user=1;
    const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:
      "import {createRoot} from 'react-dom/client'; import Editor from './src/components/admin/settings/ChatRetentionSettings';"+
      "createRoot(document.body).render(<Editor initialScope='1' auditOnly={location.pathname==='/audit'}/>);"},
      jsx:'automatic',write:false,bundle:true,define:{'process.env.NODE_ENV':'"production"'}});
    const css=await postcss([tailwind('./tailwind.config.ts')]).process(readFileSync('src/app/globals.css','utf8'),{from:'src/app/globals.css'});
    browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(10000);
    const errors=[];
    let confirmations=0;
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.resourceType()==='document')return route.fulfill({contentType:'text/html',body:
        '<!DOCTYPE html><body><style>'+css.css+'</style><script src="/editor.js"></script></body>'});
      if(url.pathname==='/editor.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
      if(!url.pathname.startsWith(endpoint))return route.fulfill({status:404,body:''});
      const method=req.method();
      const api=url.pathname===endpoint?settings:cleanup;
      const request=new Request(req.url(),{method,headers:{...req.headers(),host:url.host},body:req.postData()});
      const response=await api[method](request);
      const body=await response.text();
      assert.doesNotMatch(body,/private chat title|item-\d/);
      if(method==='POST' && req.postDataJSON().action==='confirm') {
        confirmations++;
        // Drop the response after commit. The UI must recover without another POST.
        return route.abort();
      }
      return route.fulfill({status:response.status,contentType:'application/json',body});
    });
    const button=name=>page.getByRole('button',{name,exact:true});
    const open=button('Delete eligible chats now');
    await page.goto(origin+'/audit');
    await page.getByText('Recent retention activity').waitFor();
    assert.equal(await open.count(),0);
    await page.goto(origin+'/settings');
    await page.getByLabel('Retention workspace').selectOption('2');
    await page.getByText(/Enable and save automatic/).waitFor();
    assert.ok(await open.isDisabled());
    await page.getByLabel('Retention workspace').selectOption('1');
    await open.click();
    const remove=button('Permanently delete');
    assert.ok(await remove.isDisabled());
    await button('Delete before grace ends').click();
    const phrase=page.getByLabel(/Type DELETE EARLY/);
    await page.getByLabel(/Reason for deletion/).fill('Synthetic acceptance test');
    await phrase.fill('DELETE EARLY 1 FROM Alpha');
    assert.ok(await remove.isDisabled());
    await page.getByLabel(/remaining warning time/).check();
    assert.ok(await remove.isEnabled());
    assert.ok(await remove.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===el;
    }));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    if(process.env.WORKSPACE_PREVIEWS)await page.screenshot({path:process.env.WORKSPACE_PREVIEWS+'/early.png'});
    await remove.click();
    await page.getByText(/Early cleanup · queued/).waitFor();
    await page.reload();
    await page.getByText(/Early cleanup · queued/).waitFor();
    assert.ok(await open.isDisabled());
    const files=[];
    collections.add('uploads-vector-test');
    await assert.rejects(cleanupRemovedThreads('member@test',['vector-test'],true),/Incomplete thread storage cleanup/);
    failVector=false;
    await cleanupRemovedThreads('member@test',['vector-test'],true);
    assert.ok(!collections.has('uploads-vector-test'));
    stop=startCleanupWorker(db,async(email,ids)=>{
      files.push([email,ids]);
      await cleanupRemovedThreads(email,ids,true);
    });
    await page.getByText(/1 reviewed · 1 deleted/).waitFor();
    await page.getByText(/Cleanup completed/).waitFor();
    await page.getByText(/Updated policy preview · 2 categorized/).waitFor();
    assert.equal(confirmations,1);
    assert.deepEqual(files,[['member@test',['item-3']]]);
    assert.deepEqual(await query('SELECT * FROM chat_retention_policies'),saved);
    assert.equal(existsSync(getThreadUploadsDir('member@test','item-3')),false);
    assert.equal(existsSync(getThreadUploadsDir('member@test','item-1')),true);
    assert.deepEqual(await query('SELECT id FROM upload_documents'),[{id:'item-1'}]);
    assert.deepEqual([...collections],['uploads-item-1']);
    assert.deepEqual(await query('SELECT id FROM data_csv_configs'),[{id:'item-1'}]);
    assert.equal((await query('SELECT * FROM retention_items WHERE email IS NOT NULL')).length,0);
    assert.equal((await query('SELECT * FROM threads')).length,2);
    await page.goto(origin+'/audit');
    await page.getByText(/Early cleanup confirmed/).waitFor();
    assert.equal(await open.count(),0);
    assert.deepEqual(errors,[]);
    console.log('Passed real retention routes, admin and audit UI, mobile override, lost response, reload, worker and file handoff');
  } finally {
    stop?.();
    await browser?.close();
    rmSync(data,{recursive:true,force:true});
    try {await query('DROP SCHEMA '+schema+' CASCADE');} finally {await db.destroy();}
  }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
