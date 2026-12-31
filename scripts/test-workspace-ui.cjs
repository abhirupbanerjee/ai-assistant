// Render the actual workspace with synthetic account, routing and API responses.
const { build } = require('esbuild');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

async function check() {
  const fixtures = {
    'next/navigation': 'const router={replace(){},push(){}};export const useRouter=()=>router, usePathname=()=>location.pathname, useSearchParams=()=>new URLSearchParams(location.search);',
    'next-auth/react': 'export const useSession=()=>({status:location.pathname==="/"?"unauthenticated":"authenticated",data:{user:{email:"tester@example.test",name:"Test user",role:"admin"}}}),signOut=()=>{};',
    'next/link': 'export default function Link({href,children,onClick,...props}){return <a {...props} href={href} onClick={e=>{onClick?.(e);e.preventDefault();history.pushState(null,"",href);window.renderApp()}}>{children}</a>}',
    'next/dynamic': 'import {lazy} from "react";export default loader=>lazy(loader);',
  };
  const [bundle, css] = await Promise.all([
    build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:
      "import {createRoot} from 'react-dom/client';"+
      "import {ToastProvider} from './src/contexts/ToastContext';"+
      "import Admin from './src/app/admin/page';"+
      "import Landing from './src/app/page';"+
      "import Shell from './src/components/layout/WorkspaceShell';"+
      "import Champ from './src/app/(workspace)/champ/page';"+
      "import Sites from './src/app/(workspace)/sites/page';"+
      "import Dev from './src/app/(workspace)/dev/page';"+
      "const root=createRoot(document.body);window.renderApp=()=>root.render(location.pathname==='/admin'?<Admin/>:location.pathname==='/'?<Landing/>:<ToastProvider><Shell scope='fixture' email='tester@example.test' brand='ABAI' icon='ai-neural' organization='AB'>{location.pathname==='/sites'?<Sites/>:location.pathname==='/dev'?<Dev/>:location.pathname==='/champ'?<Champ/>:null}</Shell></ToastProvider>);window.renderApp();"},
      plugins:[{name:'local-ui',setup(b){
        b.onResolve({filter:/^(?:next\/(?:navigation|link|dynamic)|next-auth\/react)$/},a=>({path:a.path,namespace:'fixture'}));
        // Exercise the real dashboard, sidebar and retention editor without bundling unrelated admin tabs.
        b.onResolve({filter:/^@\/components\/admin\//},a=>{
          if (!a.path.endsWith('/AdminSidebarMenu') && !a.path.endsWith('/ChatRetentionSettings'))
            return {path:'other-admin-tabs',namespace:'fixture'};
        });
        fixtures['other-admin-tabs']='export default function Stub(){return null} export {Stub as AgentBotsManagement,Stub as AgentBotDetail}';
        b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:fixtures[a.path],resolveDir:process.cwd(),loader:'tsx'}));
      }}],bundle:true,write:false,jsx:'automatic',define:{'process.env.NEXT_PUBLIC_DESKTOP_CHAT_V2': '"false"', 'process.env':'{}','process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}}),
    postcss([tailwind('./tailwind.config.ts')]).process(readFileSync('src/app/globals.css','utf8'),{from:'src/app/globals.css'}),
  ]);
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    for (const width of [1280,768,390,320]) {
      const page=await browser.newPage({viewport:{width,height:850}});
      const errors=[];
      page.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,200))});
      page.setDefaultTimeout(5000);
      const thread={id:'one',title:'Meeting notes',categories:[],createdAt:new Date(),updatedAt:new Date()};
      const models=[{id:'local',displayName:'Local',enabled:true,isDefault:true}];
      let policy={enabled:false,uncategorizedDays:30,categorizedDays:180,protectPinned:true,notify:true,warningDays:7,revision:0,graceUntil:null};
      let reviewed, rejectSave=true;
      let manual=[{id:'old',title:'Old notes',categorized:false,due:new Date().toISOString()}];
      let site={id:'site-id',name:'Test website',subdomain:'qa-site',stage:'plan',version:1,revision_inventory:'{}',history_json:'[]'};
      const statuses=['not_run','failed','passed'];
      let chats=[{id:'scheduled',title:'Scheduled notes',categorized:true,due:new Date(Date.now()+4*86400000).toISOString()}];
      const changes=[];
      const responses={
        '/api/auth/me':{role:'user',membershipRole:'org_admin'},
        '/api/projects':{id:'sample',name:'Research',files:[]},
        '/api/branding':{botName:'ABAI'},
        '/api/task-runs':{available:true,champ:true,dev:false,unread:0},
        '/api/user/subscriptions':{subscriptions:[{categoryId:1,categoryName:'AB',isActive:true},{categoryId:2,categoryName:'Research',isActive:true}]},
        '/api/models':{models},'/api/threads/one/model':{models,availableModels:models,effectiveModel:'local',effectiveModelValid:true},
        '/api/threads/one':{...thread,messages:[],uploads:[]},
        '/api/threads/one/sources':{policy:{version:1,mode:'auto',webEnabled:true},revision:0,providerBindings:{}},
        '/api/browser-sessions/desktop':{enabled:true,auto:true,cloud:true},
        '/api/connectors/sources':{bindings:[],providers:[]},
        '/api/champ':{enabled:false,activity:[{id:'report',state:'completed',objective:'Monthly report',coverage:'complete',created_at:new Date()}],responsibilities:[],threads:[]},
      };
      await page.route('**/*',route=>{
        const req=route.request(), path=new URL(req.url()).pathname;
        if(req.resourceType()==='document') return route.fulfill({contentType:'text/html',body:'<html><body></body></html>'});
        if(new URL(page.url()).pathname==='/admin' && (path==='/api/admin/settings'||path==='/api/admin/stats')) {
          errors.push('Organization admins should only load scoped settings');
          return route.fulfill({status:403,json:{}});
        }
        if(path==='/api/admin/settings/chat-retention/cleanup') {
          if(req.method()==='GET')return route.fulfill({json:{run:null}});
          const body=req.postDataJSON();
          assert.deepEqual(body,{action:'preview',scope:7,mode:'normal'});
          return route.fulfill({json:{id:'preview',scope:7,workspace:'AB',mode:'normal',eligible:3,
            pastLimit:3,blocked:0,pinned:0,owners:2,protected:6,projects:0,excludedPins:0,uncategorized:12,
            protectPinned:true,days:120,cutoff:new Date(),expires:new Date(Date.now()+300000),phrase:'DELETE 3 FROM AB'}});
        }
        if(path==='/api/admin/settings/chat-retention') {
          if(req.method()==='GET')return route.fulfill({json:{workspaces:[{id:7,name:'AB'},{id:8,name:'Other'}],scope:7,policy,audit:[],cleanupEnabled:true}});
          const body=req.postDataJSON();
          assert.equal(body.scope,7);
          assert.equal(body.revision,policy.revision);
          if(body.action==='preview'){
            reviewed=body.policy;
            return route.fulfill({json:{token:'reviewed',grace:reviewed.enabled,counts:{uncategorized:12,categorized:3,protected:6}}});
          }
          assert.equal(body.action,'save');
          assert.equal(body.token,'reviewed');
          assert.deepEqual(body.policy,reviewed);
          if(rejectSave){
            rejectSave=false;
            return route.fulfill({status:409,json:{error:'The preview changed. Preview the policy again.'}});
          }
          policy={...body.policy,revision:1,graceUntil:null};
          return route.fulfill({json:{saved:true}});
        }
        if(path==='/api/user/sites') {
          if(req.method()==='GET')return route.fulfill({json:{projects:[site]}});
          const {action,content}=req.postDataJSON();
          if(action==='plan')site={...site,plan:content,stage:'design'};
          if(action==='design')site={...site,design:content,stage:'build'};
          if(action==='build')site={...site,stage:'preview',draft_revision:'r1'};
          if(action==='verify')site={...site,history_json:JSON.stringify([{action:'smoke_'+statuses.shift(),revision:'r1',note:site.id}])};
          return route.fulfill({json:{project:site}});
        }
        if(path==='/api/threads/retention') {
          if(req.method()==='GET')return route.fulfill({json:req.url().includes('warnings=1')?
            {count:chats.length,unassigned:false}:{scope:7,name:'AB',chats:req.url().includes('automatic=1')?chats:manual,policy,canViewUnassigned:true,canManage:true,hasMore:false}});
          changes.push(req.postDataJSON());
          if(req.postDataJSON().action==='delete-reviewed')manual=[];else chats=[];
          return route.fulfill({json:{pinned:true}});
        }
        if(path==='/api/dev')return route.fulfill({status:403,json:{error:'Dev access is unavailable.'}});
        if(path==='/api/threads')return route.fulfill({json:req.method()==='POST'?thread:{threads:[thread],total:1}});
        return route.fulfill({json:responses[path]||{}});
      });
      const open=async path=>{
        await page.goto('https://workspace.test'+path);
        await page.addStyleTag({content:css.css + readFileSync('src/app/admin/admin.css','utf8')});
        await page.addScriptTag({content:bundle.outputFiles[0].text});
      };
      const click=name=>page.getByRole('button',{name,exact:typeof name==='string'}).click();
      const nav=name=>page.getByRole('link',{name,exact:true}).click();
      const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      const snap=async name=>{
        if(process.env.WORKSPACE_PREVIEWS)await page.screenshot({path:process.env.WORKSPACE_PREVIEWS+'/'+name+'-'+width+'.png',fullPage:true});
      };
      const retentionUrl='/admin?tab=settings&section=chat-retention&retentionScope=7';
      await open(retentionUrl);
      const field=name=>page.getByRole('spinbutton',{name,exact:true});
      const save=page.getByRole('button',{name:'Save changes',exact:true});
      assert.equal(await field('Uncategorized chats · manual review').inputValue(),'30');
      assert.equal(await field('Categorized chats · automatic').inputValue(),'180');
      assert.ok(await save.isDisabled());
      const cleanup=page.getByRole('button',{name:'Delete eligible chats now'});
      assert.ok(await cleanup.isDisabled());
      await click('Preview affected chats');
      await page.getByRole('dialog',{name:'Retention preview'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Confirm save'}).count(),0);
      await click('Close');
      await page.getByLabel('Automatically delete inactive categorized chats').check();
      await page.getByText(/Unsaved changes/).waitFor();
      assert.equal(await cleanup.count(),0);
      await field('Warning period').fill('');
      assert.ok(await save.isDisabled());
      await page.getByLabel('Show advance warnings in Chat').uncheck();
      assert.ok(await save.isEnabled());
      await page.getByLabel('Show advance warnings in Chat').check();
      const prompts=[];
      const dismissDiscard=async dialog=>{prompts.push(dialog.message());await dialog.dismiss();};
      page.on('dialog',dismissDiscard);
      await page.getByLabel('Retention workspace').selectOption('8');
      assert.equal(await page.getByLabel('Retention workspace').inputValue(),'7');
      await click(width>=768?'Expand menu':'Open admin menu');
      await click('Organization AI Setup & BYOK');
      if(width>=768) await click('Collapse menu');
      page.off('dialog',dismissDiscard);
      assert.deepEqual(prompts,Array(2).fill('Discard unsaved chat retention changes?'));
      await save.click();
      await page.getByText(/seven-day grace/).waitFor();
      await fits();
      await snap('retention');
      await click('Cancel');
      assert.equal(policy.revision,0);
      await field('Categorized chats · automatic').fill('120');
      await field('Uncategorized chats · manual review').fill('45');
      await save.click();
      await click('Confirm save');
      await page.getByText(/The preview changed/).waitFor();
      assert.equal(policy.revision,0);
      assert.equal(await field('Categorized chats · automatic').inputValue(),'120');
      await save.click();
      await click('Confirm save');
      await page.getByText(/Policy saved/).waitFor();
      assert.ok(await save.isDisabled());
      assert.equal(policy.uncategorizedDays,45);
      assert.equal(policy.categorizedDays,120);
      await open('/chat');
      await open(retentionUrl);
      assert.equal(await field('Uncategorized chats · manual review').inputValue(),'45');
      assert.equal(await field('Categorized chats · automatic').inputValue(),'120');
      assert.ok(await page.getByLabel('Automatically delete inactive categorized chats').isChecked());
      assert.ok(await save.isDisabled());
      await snap('retention-saved');
      await cleanup.click();
      const deletion=page.getByRole('dialog',{name:'Review eligible chats'});
      await deletion.waitFor();
      await page.waitForFunction(()=>document.activeElement?.textContent==='Cancel');
      await deletion.getByLabel(/Reason for deletion/).fill('Disposable test workspace');
      const phrase=deletion.getByLabel(/Type DELETE/);
      await phrase.fill('DELETE 2 FROM AB');
      const remove=deletion.getByRole('button',{name:'Permanently delete'});
      assert.ok(await remove.isDisabled());
      assert.ok(await remove.evaluate(el=>{
        const box=el.getBoundingClientRect();
        return box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth &&
          document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===el;
      }));
      await phrase.fill('DELETE 3 FROM AB');
      assert.ok(await remove.isEnabled());
      await phrase.press('Enter');
      assert.ok(await deletion.isVisible());
      await fits();
      await snap('cleanup-confirm');
      await page.keyboard.press('Escape');
      await deletion.waitFor({state:'hidden'});
      await cleanup.click();
      assert.equal(await phrase.inputValue(),'');
      await click('Cancel');
      await open('/');
      await page.getByText(/meeting notes/).waitFor();
      const checkDev=async example=>{
        const card=page.getByRole('button',{name:/Explore Dev/});
        assert.match(await card.innerText(),/Technical design and review/);
        assert.match(await card.innerText(),example);
        await card.click();
        await page.getByText(/Design review · .*cyber review/).waitFor();
        assert.equal(await page.getByRole('link',{name:'Sign in to Dev'}).getAttribute('href'),'/auth/signin?callbackUrl=%2Fdev');
        await fits();
        await page.keyboard.press('Escape');
        await page.getByRole('link',{name:'Sign in to Dev'}).waitFor({state:'hidden'});
      };
      await snap('personal');
      await checkDev(/my app’s code and cyber risks/);
      await click('For my organization');
      await page.getByText(/regulator/).first().waitFor();
      await fits();
      await snap('front');
      await checkDev(/dashboard code and assess cyber risks/);
      await page.getByText('What can leave the workspace?').click();
      await page.getByText(/Cloud models can receive prompts/).waitFor();
      await click(/Explore Sites/);
      assert.equal(await page.getByRole('link',{name:'Sign in to Sites'}).getAttribute('href'),'/auth/signin?callbackUrl=%2Fsites');
      await page.keyboard.press('Escape');
      await click(/Explore Champ/);
      assert.equal(await page.getByRole('link',{name:'Sign in to Champ'}).getAttribute('href'),'/auth/signin?callbackUrl=%2Fchamp');
      await open('/chat');
      const message=page.getByRole('textbox',{name:'Message',exact:true});
      await message.waitFor();
      await page.getByText('Select category',{exact:true}).waitFor();
      await fits();
      await click(/Model · Local/);
      await click('Auto (recommended)');
      await page.getByText('Model · Auto',{exact:true}).waitFor();
      await snap('chat');
      await click('Select a category');
      await page.getByRole('option',{name:'Research'}).click();
      await page.getByRole('button',{name:'Category: Research'}).waitFor();
      await click('Research a topic');
      const draft=await message.inputValue();
      assert.match(draft,/Research/);
      await nav('Champ');
      const report=page.getByRole('button',{name:/Monthly report/});
      await report.waitFor();
      assert.ok(await report.isDisabled());
      await nav('Dev');
      await page.getByRole('alert').waitFor();
      assert.equal(await page.getByText('Read-only').count(),0);
      await nav('Sites');
      await page.getByText('New website',{exact:true}).waitFor();
      await fits();
      await snap('sites');
      if(width===1280) {
        await click(/Test website/);
        await page.getByLabel(/Plan: requirements/).fill('Synthetic plan');
        await click('Save plan and continue');
        assert.equal(await page.getByLabel(/Design: visual/).inputValue(),'');
        await page.getByLabel(/Design: visual/).fill('Separate design');
        await click('Save design and continue');
        await click('Build isolated preview');
        for(const text of ['Preview check did not run','Preview check failed','Preview check passed']) {
          await click(/Run preview check/);
          await page.getByText(text,{exact:false}).waitFor();
          await page.getByText(/Server browser check/).getByText(text.endsWith('run')?'not run':text.split(' ').pop(),{exact:true}).waitFor();
          assert.equal(await page.getByRole('button',{name:/approve for deployment/}).isDisabled(),!text.endsWith('passed'));
          assert.equal(await page.getByText('verify completed.').count(),0);
        }
      }
      await nav('Chat');
      assert.equal(await message.inputValue(),draft);
      await click(/due for deletion soon/);
      await page.getByText('Scheduled notes',{exact:true}).waitFor();
      assert.equal(await page.getByText('Delete now').count(),0);
      await click('Pin to keep');
      await page.getByText('No chats scheduled in this view.').waitFor();
      await page.keyboard.press('Escape');
      await click('Recent chats');
      const drawer=page.getByRole('dialog',{name:'Recent chats'});
      await drawer.getByText('Meeting notes',{exact:true}).waitFor();
      assert.ok(await drawer.evaluate(el=>el.parentElement===document.body && el.scrollWidth<=el.clientWidth &&
        el.getBoundingClientRect().height===innerHeight && getComputedStyle(el).transform==='none' &&
        (innerWidth>=640 || el.getBoundingClientRect().width===innerWidth)));
      await snap('sidebar');
      await click('Storage & retention');
      await page.getByText('Old notes',{exact:true}).waitFor();
      await page.getByText(/inactive for over 45 days/).waitFor();
      await fits();
      assert.match(await page.getByRole('link',{name:'Manage retention'}).getAttribute('href'),/retentionScope=7/);
      await page.getByLabel('Old notes').check();
      await snap('cleanup');
      await click('Review deletion (1)');
      await click('Cancel');
      assert.deepEqual(changes,[{action:'pin',id:'scheduled',scope:7}]);
      await click('Review deletion (1)');
      await click('Permanently delete');
      await page.getByText('No chats eligible for manual cleanup.').waitFor();
      assert.deepEqual(changes[1],{action:'delete-reviewed',ids:['old'],scope:7});
      await page.keyboard.press('Escape');
      await click('Meeting notes');
      await page.waitForFunction(()=>document.querySelector('textarea[aria-label=Message]')?.value==='');
      await message.fill('Private thread draft');
      await click('New chat');
      await page.waitForFunction(d=>document.querySelector('textarea[aria-label=Message]')?.value===d,draft);
      await open('/chat');
      await page.waitForFunction(d=>document.querySelector('textarea[aria-label=Message]')?.value===d,draft);
      if(width<768) await click('Workspace menu');
      await nav('Files & outputs');
      await page.getByText('Choose a chat to see its files').waitFor();
      await click('Meeting notes');
      await page.getByText('Artifacts',{exact:true}).first().waitFor();
      if(width<768) await page.keyboard.press('Escape');
      await click('New chat');
      await page.waitForFunction(d=>document.querySelector('textarea[aria-label=Message]')?.value===d,draft);
      await click(/Attach content/);
      await page.getByText('Add Content',{exact:true}).waitFor();
      assert.equal(await message.inputValue(),draft);
      await page.keyboard.press('Escape');
      await page.getByText('Tools & sources',{exact:true}).click();
      await page.getByLabel('Answer source mode').waitFor();
      await fits();
      assert.deepEqual(errors,[]);
      await page.close();
      console.log('Workspace checks passed at',width);
    }
  } finally {await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1});
