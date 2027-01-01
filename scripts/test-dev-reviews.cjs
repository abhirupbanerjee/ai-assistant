// Run with a TypeScript require hook and TASK_TEST_SOCKET pointing at disposable PostgreSQL.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {randomUUID}=require('node:crypto');
const {chromium}=require('playwright');
const {buildSync}=require('esbuild');
const {Pool}=require('pg');
const {Kysely,PostgresDialect}=require('kysely');
const {catalog}=require('../src/lib/dev/service');
const {reviews}=require('../src/lib/dev/reviews/service');

async function main(){
  const socket=process.env.TASK_TEST_SOCKET;
  assert.ok(socket?.startsWith('/'));
  const schema='review_ui_'+randomUUID().replaceAll('-','');
  const pool=new Pool({host:socket,port:5432,user:'pilot',database:'postgres',options:'-c search_path='+schema});
  const db=new Kysely({dialect:new PostgresDialect({pool})});
  const css=process.env.REVIEW_CSS ? readFileSync(process.env.REVIEW_CSS,'utf8') :
    (await require('postcss')([require('tailwindcss')('./tailwind.config.ts')])
      .process(readFileSync('src/app/globals.css','utf8'),{from:'src/app/globals.css'})).css;
  const script=buildSync({stdin:{contents:`
    import {createRoot} from 'react-dom/client';
    import Dev from './src/app/(workspace)/dev/page';
    import Sites from './src/app/sites/Prototypes';
    import {ReviewSummary,ReviewAccess,SendToDev} from './src/components/reviews/Chat';
    const q=new URLSearchParams(location.search);
    createRoot(document.body).render(location.pathname==='/sites'?<Sites/>:location.pathname==='/chat'?
      q.has('review')?<ReviewSummary id={q.get('review')} version={Number(q.get('record'))} close={()=>{}}/>:
      <ReviewAccess><SendToDev id="msg" text="Two providers"/></ReviewAccess>:<Dev/>);
  `,loader:'tsx',resolveDir:process.cwd()},bundle:true,jsx:'automatic',write:false,
    tsconfig:'tsconfig.json',define:{'process.env':'{}','process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  await pool.query('CREATE SCHEMA '+schema);
  try{
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await pool.query(`
      INSERT INTO organizations(id,name) VALUES (7,'Example');
      INSERT INTO users(id,email,role,active_organization_id) VALUES (1,'owner@test','user',7),(2,'reviewer@test','user',7);
      INSERT INTO organization_memberships(user_id,organization_id) VALUES(1,7),(2,7);
      INSERT INTO threads(id,user_id,organization_id,title) VALUES ('t',1,7,'Test');
      INSERT INTO messages(id,thread_id,role,content) VALUES ('msg','t','user','Two providers');
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by)
        VALUES ('a','browser_task_start',1,'{"devEnabled":true,"devReviewsEnabled":true,"devReviewChatEnabled":true}','test');`);
    const errors=[];
    for(const width of [1280,390]){
      const page=await browser.newPage({viewport:{width,height:850}});
      page.setDefaultTimeout(8000);
      let actor=1,conflicts=0;
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',dialog=>dialog.accept());
      await page.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        assert.equal(url.origin,'https://fixture.test');
        try{
          if(url.pathname==='/api/config/disclaimer' && req.method()==='GET')return await route.fulfill({json:{enabled:false}});
          if(url.pathname==='/api/dev')return await route.fulfill({json:{...await catalog(db,actor),prototypes:true}});
          if(url.pathname==='/api/dev/reviews')return await route.fulfill({json:await reviews(db,actor,req.postDataJSON())});
          assert.ok(!url.pathname.startsWith('/api/'),url.pathname);
          return await route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'});
        }catch(e){
          if(e.status===409)conflicts++;else errors.push(e.message);
          await route.fulfill({json:{error:e.message},status:e.status||400});
        }
      });
      const go=async path=>{
        await page.goto('https://fixture.test'+path);
        await page.addStyleTag({content:css});
        await page.addScriptTag({content:script});
      };
      const button=name=>page.getByRole('button',{name,exact:typeof name==='string'});
      const click=name=>button(name).click();
      const fit=async name=>{
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,name);
        if(process.env.REVIEW_CAPTURES)await page.screenshot({path:process.env.REVIEW_CAPTURES+'/'+name+width+'.png'});
      };
      await go('/dev');
      await button(/Design or review/).waitFor();
      await fit('home');
      await click(/Design or review/);
      await page.getByLabel('Project name').fill('Provider performance');
      await page.getByLabel('Scope and acceptance criteria').fill('Two providers');
      await click('Technical design');
      await click('Use dashboard example');
      await page.getByLabel('Data owner confirmation reference').fill('Meeting record 2');
      await click('Save draft');
      await page.getByText(/Record 2$/).waitFor();
      for(const view of ['C4 containers','Sequence','Field lineage']){
        await click(view);
        for(const mode of ['Preview','Split']){
          if(mode==='Split')await click(mode);
          // Wait for the mounted preview, bypassing Mermaid's temporary render surface.
          await page.evaluate(()=>document.fonts.ready);
          // Switching modes can remount the SVG. Resolve it and measure its labels
          // in the same frame, after the new scroll panel has acquired dimensions.
          await page.waitForFunction(()=>{
            const el=document.querySelector('.diagram-viewer div.max-w-full > svg[id^="mermaid-canvas"]');
            const panel=el?.parentElement?.parentElement;
            if(!panel)return false;
            const box=panel.getBoundingClientRect();
            const labels=[...el.querySelectorAll('text,foreignObject')].map(n=>n.getBoundingClientRect()).filter(b=>b.width&&b.height);
            return panel.clientWidth>0 && panel.clientHeight>0 && labels.length>0 && labels.every(b=>
              b.top-box.top+panel.scrollTop>=-1 && b.bottom-box.top+panel.scrollTop<=panel.scrollHeight+1 &&
              b.left-box.left+panel.scrollLeft>=-1 && b.right-box.left+panel.scrollLeft<=panel.scrollWidth+1);
          },null,{timeout:15000}).catch(cause=>{
            throw new Error(view+' '+mode+' has unreachable labels at '+width,{cause});
          });
          console.log('Reachable diagram labels',view,mode,width);
          await fit(view.replaceAll(' ','-')+'-'+mode);
        }
        await click('Source');
        await page.locator('[data-mode="source"] code').waitFor();
        await click(view);
      }
      await fit('design');
      await click('Decisions');
      await page.getByText('Manage assignments').click();
      await page.getByLabel('Independent reviewer email').fill('reviewer@test');
      await click('Update assignments');
      await page.getByText(/Reviewer #2/).waitFor();
      await click('Submit for review');
      await page.getByText(/v1 · Submitted/).waitFor();
      const url=new URL(page.url()),id=url.searchParams.get('review');
      actor=2;
      await go(url.pathname+url.search);
      await click('Decisions');
      await page.getByLabel('Decision or revision rationale').fill('Validated design');
      await click('Approve Technical design');
      await page.getByText('Ready for reviewed scope').waitFor();
      await fit('decision');
      await click('Findings');
      await page.getByLabel('Observation').fill('Missing data owner');
      await click('Technical design');await click('Findings');
      assert.equal(await page.getByLabel('Observation').inputValue(),'Missing data owner');
      await click('Decisions');
      await page.getByLabel('Decision or revision rationale').fill('Confirm with provider');
      await click('Scope');await click('Decisions');
      assert.equal(await page.getByLabel('Decision or revision rationale').inputValue(),'Confirm with provider');
      await click('Findings');await click('Add comment');
      await page.getByText(/Record 6$/).waitFor();
      assert.equal(await page.getByLabel('Observation').inputValue(),'');
      await click('Decisions');
      assert.equal(await page.getByLabel('Decision or revision rationale').inputValue(),'Confirm with provider');
      await click('History');await click('View record 1');
      await page.getByText(/Historical snapshot/).waitFor();
      await page.getByText(/Record 1$/).waitFor();
      await click('Decisions');
      await page.getByText(/Owner #1 · Independent reviewer unassigned/).waitFor();
      await go('/dev');
      await page.getByRole('link',{name:/Provider performance/}).first().waitFor();
      await click('Needs my review');
      assert.equal(await page.getByRole('link',{name:/Provider performance/}).count(),0);
      await click('Recent work');
      await page.getByRole('link',{name:/Provider performance/}).first().waitFor();
      await go('/chat?review='+id+'&record=6');
      await page.getByText('Two providers').waitFor();
      actor=1;
      await go('/chat');await click('Send to Dev');await click('Confirm excerpt');
      await page.waitForURL('**/dev?review=*');
      await go('/sites');
      await click('Try synthetic data');
      const frame=page.frameLocator('iframe');
      await frame.getByText('66.7%').waitFor();
      await frame.locator('#role').selectOption({label:'Steward'});
      await frame.getByRole('button',{name:'Confirm date'}).click();
      await frame.getByText('50%').waitFor();
      await frame.getByRole('button',{name:'Reset example'}).click();
      await frame.getByText('66.7%').waitFor();
      await fit('prototype');
      await go('/dev');await click(/Design or review/);
      const scope=page.getByLabel('Scope and acceptance criteria');
      await scope.fill('Local scope');
      const key=new URL(page.url()).searchParams.get('review'),context=(await catalog(db,1)).context;
      const other=(action,version,extra={})=>reviews(db,1,{id:key,context,action,version,request:randomUUID(),...extra});
      await other('comment',1,{reason:'Concurrent comment'});
      const save=()=>click(width<1024?'Save changes':'Save draft');
      await save();
      await page.getByText(/Review changed · Record 2/).waitFor();
      const copies=page.getByText('View full copies (JSON)');
      assert.equal(await page.getByLabel('Your unsaved copy').isVisible(),false);
      await page.getByText('Local scope',{exact:true}).waitFor();
      await copies.click();
      assert.equal(JSON.parse(await page.getByLabel('Your unsaved copy').inputValue()).scope,'Local scope');
      await copies.click();
      await fit('conflict');
      await click('Merge my changes');await save();
      await page.getByText(/Record 3$/).waitFor();
      const saved=(await other('open',3)).body;
      assert.equal(saved.messages[0].note.reason,'Concurrent comment');
      assert.equal(saved.draft.scope,'Local scope');
      await scope.fill('Local correction');
      await page.getByLabel('Exclusions and limitations').fill('My exclusions');
      await other('save',3,{draft:{...saved.draft,title:'Remote name',scope:'Remote scope',exclusions:'Saved exclusions'}});
      await save();
      await page.getByText(/Both copies changed/).waitFor();
      const group=name=>page.getByRole('group',{name,exact:true});
      const scopeDiff=group('Scope and acceptance criteria');
      await scopeDiff.getByText('Local correction',{exact:true}).waitFor();
      await scopeDiff.getByText('Remote scope',{exact:true}).waitFor();
      assert.ok(await scopeDiff.getByRole('radio',{name:'Your edit'}).isChecked());
      await group('Exclusions and limitations').getByRole('radio',{name:'Latest saved'}).check();
      await fit('overlap');
      await copies.click();
      assert.equal(JSON.parse(await page.getByLabel('Latest saved copy').inputValue()).scope,'Remote scope');
      await click('Merge my changes');
      assert.equal(await page.getByLabel('Project name').inputValue(),'Remote name');
      assert.equal(await scope.inputValue(),'Local correction');
      assert.equal(await page.getByLabel('Exclusions and limitations').inputValue(),'Saved exclusions');
      assert.equal((await other('open',4)).version,4);
      await save();await page.getByText(/Record 5$/).waitFor();
      await scope.fill('Discard this');
      await other('comment',5,{reason:'Another concurrent action'});
      await save();await click('Discard my changes');
      assert.equal(await scope.inputValue(),'Local correction');
      // Simultaneous list edits stay intact, including removed or reordered rows.
      await click('Technical design');await click('Use dashboard example');
      const remote=(await other('open',6)).body.draft;
      remote.design.components=[{id:randomUUID(),name:'Saved service',owner:'QA',location:'Local',responsibility:'Combine'}];
      remote.design.decision='Record the scope';remote.design.target='QA target';
      await other('save',6,{draft:remote});await save();
      const listDiff=group('Technical design · Components');
      await listDiff.getByText(/Saved service/).waitFor();
      await listDiff.getByRole('radio',{name:'Your edit'}).check();
      await click('Merge my changes');await click('Technical design');
      assert.equal(await page.getByLabel('Component',{exact:true}).count(),3);
      await save();await page.getByText(/Record 8$/).waitFor();
      await page.getByLabel('Data owner confirmation reference').fill('Confirmation');
      await save();await page.getByText(/Record 9$/).waitFor();
      await click('Scope');await scope.fill('Unsaved after submission');
      await other('submit',9);await save();
      await page.getByText(/no longer editable/).waitFor();
      await page.getByText('Unsaved after submission',{exact:true}).waitFor();
      assert.equal(await button('Merge my changes').count(),0);
      await click('Discard my changes');
      await page.getByText(/Record 10$/).waitFor();
      assert.equal(conflicts,5);
      await page.close();
      assert.deepEqual(errors,[]);
      console.log('Passed review and prototype workflow at',width);
    }
  }finally{
    await browser.close();
    await pool.query('DROP SCHEMA '+schema+' CASCADE');await db.destroy();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
