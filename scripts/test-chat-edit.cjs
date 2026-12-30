// PROJECT_TEST_SOCKET=/tmp/<name>/socket node -r tsx/cjs scripts/test-chat-edit.cjs
// Disposable PostgreSQL only. No model calls, external notifications or production data.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');
const { NextRequest } = require('next/server');
const socket = process.env.PROJECT_TEST_SOCKET;
assert.match(socket || '', /^\/tmp\/[A-Za-z0-9_-]+\/socket$/);
const schema = 'test_' + randomUUID().replaceAll('-', '');
const pool = new Pool({ host: socket, port: 55481, user: 'cbob', database: 'postgres', options: '-c search_path=' + schema });
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
function stub(name, exports) {
  const filename = require.resolve('@/lib/' + name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
stub('db/kysely', { getDb: async () => db, getReadyDb: async () => db, transaction: fn => db.transaction().execute(fn) });
const memory = require('@/lib/db/compat/category-memory');
const { threadEditor } = require('@/lib/db/compat/thread-edit');
let owner = 1, inference = [], context, notices = 0;
const actor = {id:'a@example.invalid',email:'a@example.invalid',role:'admin'};
stub('auth',{getCurrentUser:async()=>owner ? actor : null});
stub('users',{getUserId:async()=>owner});
stub('db/compat/task-plans',{});
stub('docgen/html/recovery',{});
stub('chat-runs/store',{claimChatRun:async()=>({close:async()=>{}})});
stub('connectors/strict-chat',{strictChatGate:async()=>null});
stub('browser/policy',{chatBrowser:async()=>({webSearchEnabled:false})});
stub('rate-limiter',{rateLimitMiddleware:()=>null});
stub('memory',{assemblePersonalMemoryContext:async()=>({promptContext:''})});
stub('summarization',{countTokens:()=>1,updateThreadTokenCount:async()=>{},getThreadSummary:async()=>null});
stub('openai',{createEmbedding:async()=>[0]});
stub('vector-store',{getVectorStore:async()=>({ query:async()=>({ids:[]}) })});
stub('pptxgen/author-model',{presentationAuthorForTurn:async()=>null});
stub('auto-model-selector',{isAutoSentinel:()=>false});
stub('memory-extraction-model',{memoryExtractionOptions:async()=>({})});
stub('llm-fallback',{buildModelsToTry:async()=>({models:['local']}),
  withModelFallback:async({execute})=>({result:await execute('local'),usedModel:'local',switches:[]})});
stub('rag',{ragQuery:async(_msg,history,_uploads,slugs,prompt)=>{
  context={history,slugs,prompt};
  return {answer:'Understood.'};
}});
const fact = {memoryType:'decision',title:'Register',content:'The team uses the Blue register for signoff.',confidence:0.99,reusable:true};
stub('llm-utils',{callLLMForJson:async prompt=>{
  inference.push(prompt);
  return JSON.stringify({candidates:prompt.includes(fact.content)?[fact]:[]});
}});
stub('db/compat',{...memory,getUserByEmail:async()=>({...actor,id:1}),
  getMemorySettings:async()=>({categoryMemoryEnabled:true,suggestionsEnabled:true,automaticCategoryCandidateExtractionEnabled:true,
    categoryCandidateExtractionThreshold:2,categoryCandidateConfidenceThreshold:0.85,categoryCandidateExtractionMaxTokens:600,
    categoryMemoryMaxRetrievedItems:5,categoryMemoryTokenBudget:800}),
  getSummarizationSettings:async()=>({enabled:false}),getProcessingDocumentsByCategory:async()=>[],
  getThreadModelChoice:async()=>({effectiveModel:'local'}),listCategoryMemoryReviewerIds:async()=>[1],
  createNotifications:async()=>{notices++}});
const read = () => threadEditor(db,1,'one');
stub('threads',{
  getThread:read,getThreadCategorySlugsForQuery:async()=> (await read()).categories.map(c=>c.slug),
  getUploadPaths:async()=>[],
  addMessage:async(_email,id,m)=>pool.query('INSERT INTO messages(id,thread_id,role,content) VALUES ($1,$2,$3,$4)',[m.id,id,m.role,m.content]),
  getMessages:async()=> (await pool.query("SELECT role,content FROM messages WHERE thread_id='one' ORDER BY created_at,id")).rows,
});
const routes = require('../src/app/api/threads/[threadId]/route');
const chat = require('../src/app/api/chat/route');
const request = async (body,status=200) => {
  const method=body===undefined?'GET':'PATCH';
  const response=await routes[method](new NextRequest('http://localhost/api/threads/one?edit=1',
    {method,body:JSON.stringify(body)}),{params:Promise.resolve({threadId:'one'})});
  const data=await response.json();
  assert.equal(response.status,status,JSON.stringify(data));
  return data;
};
const reply=async()=>{
  const r=await chat.POST(new NextRequest('http://localhost/api/chat',{method:'POST',
    body:JSON.stringify({threadId:'one',message:'What comes next?',activeCategoryId:1})}));
  assert.equal(r.status,200,await r.text());
};
const snapshot=async()=> (await pool.query('SELECT category_id,status,title FROM category_memories ORDER BY id')).rows;
const events=async()=> (await pool.query('SELECT category_id,outcome FROM category_memory_extraction_events ORDER BY id')).rows;
async function run() {
  await pool.query('CREATE SCHEMA '+schema);
  try {
    const ddl=readFileSync('src/lib/db/schema/postgres.sql','utf8');
    for (const table of ['organizations','users','organization_memberships','categories','super_user_categories','user_subscriptions',
      'threads','thread_categories','messages','settings','category_memories','category_memory_events','category_memory_extraction_events']) {
      const start=ddl.indexOf('CREATE TABLE IF NOT EXISTS '+table+' (');
      assert(start>=0,table);
      await pool.query(ddl.slice(start,ddl.indexOf('\n);',start)+3));
    }
    await pool.query(ddl.slice(ddl.indexOf('CREATE OR REPLACE FUNCTION update_thread_timestamp()'),
      ddl.indexOf('-- Update llm_providers updated_at timestamp')));
    await pool.query(`
      CREATE TABLE project_chats(thread text PRIMARY KEY);
      CREATE TABLE chat_runs(thread_id text,state text,lease_until timestamptz);
      INSERT INTO organizations(name,is_default) VALUES ('Default',true),('Other',false);
      INSERT INTO users(email,role,active_organization_id) VALUES ('a@example.invalid','admin',1),('b@example.invalid','user',1);
      INSERT INTO organization_memberships(organization_id,user_id) VALUES(1,1),(1,2);
      INSERT INTO categories(name,slug,created_by,organization_id) VALUES ('Alpha','alpha','test',1),('Beta','beta','test',1),('Elsewhere','else','test',2);
      INSERT INTO threads(id,user_id,title,organization_id,updated_at) VALUES('one',1,'Original',1,'2020-01-01');
      INSERT INTO messages(id,thread_id,role,content) VALUES('old','one','user','The team uses the Blue register for signoff.');
    `);
    owner=0;await request({},401);
    owner=2;await request(undefined,404);await request({title:'Wrong owner'},404);owner=1;
    const original=await request();
    assert.deepEqual(original.selection.options.map(c=>c.id),[1,2]);
    for (const invalid of [{},null,{title:'  '},{title:12},{title:'a'.repeat(101)},{categoryIds:'1'},{categoryIds:[-1]},{categoryIds:[1,1]}])
      await request(invalid,400);
    await request({title:'Rejected',categoryIds:[3]},403);
    await request({title:'Rejected',categoryIds:[27]},403);
    assert.deepEqual(await request(),original);
    const saved=await request({version:original.version,title:' First ',categoryIds:[1]});
    assert.equal(saved.title,'First');
    assert(new Date(saved.updatedAt)>new Date(original.updatedAt));
    await request({version:original.version,title:'Stale'},409);
    assert.deepEqual(await events(),[]);
    assert.deepEqual(await snapshot(),[]);
    assert.equal(inference.length,0);
    console.log('PASS owner, scope, validation, stale save and no automatic extraction on assignment');
    for (const [id,title] of [[1,'Alpha rule'],[2,'Beta rule']]) {
      const item=await memory.createCategoryMemory(id,1,{...fact,title,content:title+' applies to all future work.'});
      await memory.transitionCategoryMemory(id,item.id,1,'approve');
    }
    await reply();
    assert.deepEqual(await events(),[{category_id:1,outcome:'candidate_created'}]);
    assert.equal(inference.length,1);
    assert.equal(notices,1);
    assert.match(context.prompt,/Alpha rule/);
    const before=await snapshot();
    await request({title:'Renamed'});
    assert.deepEqual((await read()).categories.map(c=>c.id),[1]);
    await pool.query("INSERT INTO chat_runs VALUES ('one','running',now()+interval '1 minute')");
    await request({title:'Busy',categoryIds:[2]},409);
    assert.equal((await read()).title,'Renamed');
    await pool.query('DELETE FROM chat_runs');
    await request({categoryIds:[2]});
    assert.deepEqual(await snapshot(),before);
    assert.deepEqual(await events(),[{category_id:1,outcome:'candidate_created'}]);
    assert.equal(notices,1);
    assert.equal(inference.length,1);
    assert.equal(await memory.createCategoryMemorySuggestion(1,1,{...fact,title:'Stale',content:'A late result from the previous category.'},'one'),null);
    await reply();
    assert.deepEqual(context.slugs,['beta']);
    assert.match(context.prompt,/Beta rule/);
    assert.doesNotMatch(context.prompt,/Alpha rule|Register/);
    assert(inference[1].includes(fact.content));
    assert.deepEqual(await events(),[{category_id:1,outcome:'candidate_created'},{category_id:2,outcome:'candidate_created'}]);
    assert.deepEqual(await snapshot(),[...before,{category_id:2,status:'suggested',title:'Register'}]);
    assert.equal(notices,2);
    console.log('PASS move keeps old memories, next reply reads Beta and can suggest a pre-move fact for review in Beta');
    await request({categoryIds:[]});
    await reply();
    assert.equal(context.prompt,'');
    assert.equal(inference.length,2);
    assert.equal((await events()).length,2);
    await pool.query("INSERT INTO project_chats VALUES ('one')");
    await request({categoryIds:[1,2]});
    await reply();
    assert.match(context.prompt,/Alpha rule/);
    assert.equal(inference.length,2);
    await pool.query("UPDATE users SET role='user' WHERE id=1; INSERT INTO user_subscriptions(user_id,category_id,subscribed_by) VALUES(1,2,'test')");
    assert.deepEqual((await request()).selection.options.map(c=>c.id),[2]);
    await request({categoryIds:[1]},403);
    await request({categoryIds:[]},403);
    await request({categoryIds:[2]});
    await request({categoryIds:[1,2]},403);
    await pool.query("UPDATE users SET role='superuser' WHERE id=1; INSERT INTO super_user_categories(user_id,category_id,assigned_by) VALUES(1,1,'test')");
    await request({categoryIds:[1,2]});
    await pool.query("UPDATE user_subscriptions SET is_active=0");
    await request({categoryIds:[2]},403);
    assert.equal((await snapshot()).length,4);
    console.log('PASS clear, multiple categories, private project exclusion, subscription and assignment changes');
  } finally {
    await pool.query('DROP SCHEMA '+schema+' CASCADE');
  }
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>db.destroy());
