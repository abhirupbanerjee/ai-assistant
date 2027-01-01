// End-to-end rendering of the phone shell with isolated stream and preview fixtures.
// Run from the repo root with node scripts/test-phone-chat.cjs.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const PDFDocument = require('pdfkit');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

async function slidePreview() {
  const pdf = new PDFDocument({ size: [800, 450], margin: 0 });
  const bytes = [];
  pdf.on('data', (chunk) => bytes.push(chunk));
  const finished = new Promise((resolve) => pdf.on('end', () => resolve(Buffer.concat(bytes))));
  for (const [i, title] of ['Team workshop', 'Practice in pairs'].entries()) {
    if (i) pdf.addPage();
    pdf.rect(0, 0, 800, 450).fill('#133447');
    pdf
      .fillColor('#6fdfcf')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text('WORKSHOP   /   0' + (i + 1), 48, 52);
    pdf.fillColor('white').fontSize(56).text(title, 48, 165);
    pdf
      .font('Helvetica')
      .fontSize(24)
      .text(i ? 'Switch roles after ten minutes.' : 'A 45-minute session for the whole team', 48, 250);
  }
  pdf.end();
  return finished;
}

async function run(desktopScenario, options = {}) {
  const fixtures = {
    'next/navigation':
      'const router={};export const useRouter=()=>router, usePathname=()=>location.pathname, useSearchParams=()=>new URLSearchParams(location.search);',
    'next-auth/react':
      'export const useSession=()=>({status:"authenticated",data:{user:{email:"tester@example.test",name:"Test user",role:"admin"}}}),signOut=()=>{};',
    'next/link': 'export default function Link(props){return <a {...props}/>}',
    'next/dynamic':
      'import {lazy} from "react";export default loader=>lazy(async()=>{const m=await loader();return m.default?m:{default:m}});',
  };
  const [bundle, css, pdf] = await Promise.all([
    build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
      import {createRoot} from 'react-dom/client';
      import {ToastProvider} from './src/contexts/ToastContext';
      import Shell from './src/components/layout/WorkspaceShell';
      createRoot(document.body).render(<ToastProvider><Shell scope="fixture" email="tester@example.test"
        brand="ABAI" icon="ai-neural" organization="Default" /></ToastProvider>);`,
      },
      plugins: [
        {
          name: 'routing',
          setup(b) {
            b.onResolve({ filter: /^(?:next\/(?:navigation|link|dynamic)|next-auth\/react)$/ }, (a) => ({
              path: a.path,
              namespace: 'fixture',
            }));
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({
              contents: fixtures[a.path],
              resolveDir: process.cwd(),
              loader: 'tsx',
            }));
          },
        },
      ],
      bundle: true,
      write: false,
      jsx: 'automatic',
      minify: true,
      define: { 'process.env.NEXT_PUBLIC_MOBILE_CHAT_V2':'"true"', 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
      loader: { '.css': 'empty' },
    }),
    postcss([tailwind('./tailwind.config.ts')]).process(readFileSync('src/app/globals.css', 'utf8'), {
      from: 'src/app/globals.css',
    }),
    slidePreview(),
  ]);
  // Only fills missing APIs in the isolated test browser and its PDF worker.
  const shim="for(const t of [Map,WeakMap])t.prototype.getOrInsertComputed??=function(k,f){if(!this.has(k))this.set(k,f(k));return this.get(k)};Promise.try??=((f,...args)=>new Promise(resolve=>resolve(f(...args))));Uint8Array.prototype.toHex ??= function(){return Array.from(this,b=>b.toString(16).padStart(2,'0')).join('')}; Math.sumPrecise ??= xs=>Array.from(xs).reduce((a,b)=>a+b,0);Uint8Array.fromBase64 ??= s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));Uint8Array.prototype.toBase64 ??=function(){return btoa(Array.from(this,b=>String.fromCharCode(b)).join(''))};";
  const browser = await chromium.launch({ args:['--disable-gpu','--disable-threaded-animation','--disable-threaded-scrolling'], executablePath: process.env.TEST_CHROMIUM_PATH });
  try {

    const sizes = options.sizes ?? (desktopScenario ? [[1280,850,false],[1366,768,true]] : [[390,844,true],[320,568,true],[360,740,true],[767,850,true],[430,932,true]]);
    for (const [width, height,hasTouch=false] of sizes) {

      // Playwright's service worker blocker injects a navigator.serviceWorker
      // read into every frame, which throws inside an opaque sandboxed srcdoc.
      const page = await browser.newPage({ viewport:{width,height}, deviceScaleFactor:1,isMobile:width<768,hasTouch,timezoneId:"UTC",locale:"en-US",reducedMotion:"reduce",serviceWorkers:options.sandboxedPreview ? undefined : "block" });
      const errors = [];
      page.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e.stack?.slice(0, 400));
      });
      page.setDefaultTimeout(7500);await page.clock.setFixedTime(new Date("2026-12-22T14:00:00Z"));
      page.setDefaultNavigationTimeout(65000);
      page.on('console', (m) => {
        if (m.type() === 'error') console.log(m.text().slice(0, 220));
      });
      const thread = {
        id: 'one',
        title: 'Workshop agenda',
        categories: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const models = [{ id: 'local', displayName: 'Local', enabled: true, isDefault: true }];
      const responses = {
        ...(desktopScenario ? {'/api/admin/settings':{uploadLimits:{allowedTypes:['text/plain'],maxFileSizeMB:2}}} : {}),
        '/api/chat/agents': { options: [], rules: {} },
        '/api/chat/languages': { languages: [{ code: 'en', name: 'English', nativeName: 'English' }] },
        '/api/auth/me': { role: 'user', membershipRole: 'org_admin' },
        '/api/branding': { botName: 'ABAI' },
        '/api/task-runs': { available: true, champ: true, dev: false, unread: 0, runs: [], alerts: [], schedules: [] },
        '/api/user/subscriptions': { subscriptions:[{categoryId:1,categoryName:'AB',isActive:true},{categoryId:2,categoryName:'Research',isActive:true}] },
        '/api/transcribe/config': {enabled:true,minDurationSeconds:3,maxDurationSeconds:120},
        '/api/models': { models },
        '/api/threads/one/model': {
          models,
          availableModels: models,
          effectiveModel: 'local',
          effectiveModelValid: true,
        },
        '/api/threads/one': { ...thread, messages: [], uploads: [] },
        '/api/threads/one/sources': {
          policy: { version: 1, mode: 'auto', webEnabled: true },
          revision: 0,
          providerBindings: {},
        },
        '/api/browser-sessions/desktop': { enabled: true, auto: true, cloud: true, desktop: true },
        '/api/connectors/accounts': { google: { connected: true } },
        '/api/connectors/sources': { bindings: [], providers: [] },
        '/api/threads/retention': { count: 161,unassigned:false },
      };
      const filename = 'Team workshop.pptx';
      const comments = [];
      const {Document, Packer, Paragraph, TextRun}=require('docx');
      const par=(text,size=24,bold=false,color='203045')=>new Paragraph({spacing:{after:180,line:330},children:[new TextRun({text,size,bold,color,font:'Arial'})]});
      const doc=await Packer.toBuffer(new Document({sections:[{children:[
        par('FACILITATOR GUIDE     /     45 MINUTES',19,true,'0B746D'),par('Team workshop',48,true),
        par('The goal is to practise giving feedback in pairs. Each person should leave with one change to try this week.'),
        par('Opening discussion  ·  5 min',30,true),par('Ask each person to name one thing they want to learn. Use one example to start the exercise.'),
        par('Practice in pairs  ·  20 min',30,true),par('One person explains a problem. The other asks a question and offers one suggestion. Switch roles after ten minutes.'),
        par('Group review  ·  15 min',30,true),par('Invite two pairs to share what worked. Write down any questions the team still has.'),
        par('Next steps  ·  5 min',30,true),par('Ask each participant to choose one change to try this week.')
      ]}]}));
      let previewRequests = 0;
      let retryPreview = width === 390;
      const docComments = [];
      await page.route('**/*', (route) => {
        const req = route.request(),
          path = new URL(req.url()).pathname;
        if (req.resourceType() === 'document')
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:Arial,sans-serif}</style></head><body></body></html>' });
        if(path==='/guide')return route.fulfill({body:doc,contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
        if(path==='/api/user/artifact-preview/output/2')return route.fulfill({json:{sourceVersion:'v2',comments:docComments}});
        if(path==='/api/user/artifact-preview/output/2/comments'){
          const comment = {...req.postDataJSON(),commentId:'guide',artifactId:'2',artifactTitle:'Workshop guide.docx',persisted:true,kind:'general'};
          docComments.push(comment);
          return route.fulfill({json:{comment}});
        }
        if (retryPreview && path==='/api/user/artifact-preview/output/1' && req.method()==='POST') {
          retryPreview=false;
          return route.fulfill({status:503,json:{error:'Preview unavailable'}});
        }
        if (path === '/preview.pdf') {
          previewRequests++;
          return route.fulfill({ contentType: 'application/pdf', body: pdf });
        }
        if (path === '/pdfjs/pdf.worker.min.mjs')
          return route.fulfill({ contentType: 'text/javascript', body:shim+readFileSync('public'+path,'utf8') });
        if (/^\/pdfjs\/standard_fonts\/[\w.-]+$/.test(path)) return route.fulfill({ path: 'public' + path });
        if (path === '/api/user/artifact-preview/output/1')
          return route.fulfill({
            json:
              req.method() === 'GET'
                ? { sourceVersion: 'v1', comments }
                : { converted: true, pdfUrl: 'https://workspace.test/preview.pdf', renderVersion: 'render1' },
          });
        if (path === '/api/user/artifact-preview/output/1/comments') {
          const data = req.postDataJSON();
          const comment = {
            ...data,
            commentId: 'c' + comments.length,
            artifactId: '1',
            artifactTitle: filename,
            persisted: true,
            kind: data.selectedText ? 'selection' : 'page',
          };
          comments.push(comment);
          return route.fulfill({ json: { comment } });
        }
        if (path === '/api/projects') return route.fulfill({ contentType: 'application/json', body: 'null' });
        if (path === '/api/threads')
          return route.fulfill({ json: req.method() === 'POST' ? thread : { threads: [thread], total: 1 } });
        return route.fulfill({ json: responses[path] || {} });
      });
      const open = async (path) => {
        await page.goto((options.origin ?? 'https://workspace.test') + path);
        await page.addStyleTag({
          content: css.css + readFileSync('src/components/chat/viewers/pdf-preview.css', 'utf8'),
        });
        await page.addScriptTag({content:shim});await page.addScriptTag({ content: bundle.outputFiles[0].text });
      };
      const click = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).click();
      await open('/chat');
      const message = page.getByRole('textbox', { name: 'Message', exact: true });
      await page.evaluate(({filename, initialText}) => {
        const fallback = window.fetch;
        window.turns = [];
        window.fetch = async (url, options) => {
          if (url !== '/api/chat/stream') return fallback(url, options);
          window.turns.push(JSON.parse(options.body));
          const stream = new ReadableStream({
            start(controller) {
              const send = (event) =>
                controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
              window.streamEvent = send;
              window.closeStream = () => controller.close();
              window.dropStream = () => controller.error(new TypeError('Connection lost'));
              window.chunk = (text) => send({ type: 'chunk', content: text });
              window.deck = (extra = {}) =>
                send({
                  type: 'artifact',
                  subtype: 'document',
                  data: {
                    id: '1',
                    filename,
                    fileType: 'pptx',
                    fileSize: 12345,
                    fileSizeFormatted: '12 KB',
                    downloadUrl: '/download',
                    expiresAt: null,
                    ...extra,
                  },
                });
              window.done = () => {
                send({ type: 'done', messageId: 'a' + window.turns.length });
                controller.close();
              };
              options.signal.addEventListener('abort', () =>
                controller.error(new DOMException('Stopped', 'AbortError')),
              );
              send({ type: 'context_loaded', skills: [{ name: 'Writing' }], toolsAvailable: [] });
              send({ type: 'status', phase: 'generating' });
              window.guide=()=>send({type:'artifact',subtype:'document',data:{id:'2',filename:'Workshop guide.docx',fileType:'docx',fileSize:8467,fileSizeFormatted:'8 KB',downloadUrl:'/guide',expiresAt:null}});
              window.expired=()=>send({type:'artifact',subtype:'document',data:{id:'3',filename:'Old guide.docx',fileType:'docx',fileSizeFormatted:'1 KB',downloadUrl:'/expired',expiresAt:'2025-01-01T00:00:00Z'}});
              window.startSlide=()=>send({type:'tool_start',name:'pptx_gen',displayName:'Creating presentation'});
              window.endSlide=()=>send({type:'tool_end',name:'pptx_gen',success:true,duration:4100});
              window.diagram=data=>send({type:'artifact',subtype:'diagram',data});
              if(initialText) window.chunk(initialText);
            },
          });
          return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
        };
      }, {filename, initialText:options.initialText ?? 'I’ll put together a facilitator guide and slides for a 45-minute workshop.'});
      if (desktopScenario) {
        await desktopScenario({page, open, responses, hasTouch, message, click, comments, docComments, previewRequests:()=>previewRequests});
        assert.deepEqual(errors,[]);
        await page.close();
        continue;
      }
      const phase = Number(process.env.PHASE || 4);
      const expectPhone=async()=>page.locator('[data-phone-chat]').waitFor();
      const snapPhone=async name=>{
        await page.waitForTimeout(260);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        if(process.env.WORKSPACE_PREVIEWS)await page.screenshot({path:process.env.WORKSPACE_PREVIEWS+'/'+name+'-'+width+'.png'});
      };
      await expectPhone();await message.waitFor();
      await snapPhone('home');
      assert.equal(await page.getByText(/due for deletion soon/).count(),0);
      await click('Chat, open workspace menu');
      const dialog=page.getByRole('dialog',{name:'Default'});
      for(const name of ['Chat','Dev','Sites','Champ','Files & outputs'])await dialog.getByRole('link',{name,exact:true}).waitFor();
      await snapPhone('menu');await click('Close menu');
      await click('Recent chats');await page.getByText('Storage & retention',{exact:true}).first().waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog',{name:'Recent chats'}).waitFor({state:'hidden'});
      await message.fill('My draft');
      await page.setViewportSize({width:768,height});
      await page.locator('[data-desktop-composer]').waitFor();
      await page.getByText(/due for deletion soon/).first().waitFor();
      assert.equal(await message.inputValue(),'My draft');
      assert.equal(await page.locator('[data-phone-chat]').count(),0);
      await page.setViewportSize({width,height});await expectPhone();
      assert.equal(await page.locator('[data-desktop-composer]').count(),0);
      assert.equal(await message.inputValue(),'My draft');await message.fill('');
      if(phase>=2){
        await page.getByPlaceholder('Ask anything').waitFor();
        await click('Chat options');
        await snapPhone('options');
        await click('Select a category');
        await page.getByRole('option',{name:'Research'}).click();
        await page.getByRole('button',{name:'Category: Research'}).waitFor();
        await page.getByText('Prompt ideas',{exact:true}).click();
        await click('Research a topic');
        assert.match(await message.inputValue(),/Research/);
        await message.fill('Create a workshop guide and a short presentation for my team.');
        await snapPhone('write');
        await click('Send message');await page.waitForFunction(()=>!!window.guide);
        await page.locator('.streaming-live').waitFor();
        await message.fill('Keep this draft.');await message.press('Enter');
        assert.equal(await message.inputValue(),'Keep this draft.\n');
        await page.evaluate(()=>window.chunk(' The pair exercise takes 20 minutes.'));
        assert.equal(await page.evaluate(()=>window.turns.length),1);
        await snapPhone('stream');
        if (width===767) {
          await page.setViewportSize({width:768,height});
          await page.getByText(/due for deletion soon/).first().waitFor();
          await page.setViewportSize({width,height:360});await expectPhone();
          await page.locator('.streaming-live').waitFor();
          assert.equal(await message.inputValue(),'Keep this draft.\n');
          assert.equal(await page.evaluate(()=>window.turns.length),1);
          await snapPhone('short');
          await page.setViewportSize({width,height});
        }
        if(phase===2){
          await page.evaluate(()=>window.done());
          await page.getByRole('button',{name:'Send message'}).waitFor();
          assert.match(await message.inputValue(),/Keep this draft/);
          await snapPhone('reply');await click('Response actions');
          await click('Send message');await page.locator('.streaming-live').waitFor();
          await message.fill('My next draft.');await click('Stop generation');
          await page.getByRole('button',{name:'Send message'}).waitFor();
          assert.equal(await message.inputValue(),'My next draft.');
        }
      }
      if(phase>=3){
        await page.evaluate(()=>{window.guide();window.startSlide()});
        await page.getByText('Creating presentation…',{exact:true}).first().waitFor();
        await snapPhone('creating');
        await click('Files');
        const files=page.getByRole('dialog',{name:'Files in this chat'});
        await files.getByText('Workshop guide',{exact:true}).waitFor();
        await snapPhone('files');
        await files.getByRole('button',{name:/Workshop guide/}).click();
        await page.locator('section.docx-viewer').first().waitFor();
        await page.evaluate(()=>{window.endSlide();window.deck();window.done()});
        await page.locator('section.docx-viewer').first().waitFor();
        if(phase===3){
          await click('Back to artifacts');
          assert.equal(await files.isVisible(),false);
          await page.locator('main').getByRole('button',{name:/Team workshop/}).click();
          await page.locator('.artifact-pdf-text span').first().waitFor({state:'attached'});
          await click('Back to artifacts');
          await snapPhone('ready');
          assert.match(await message.inputValue(),/Keep this draft/);
        }
      }
      if(phase>=4){
        const read=page.locator('.phone-docx');
        await read.waitFor();
        await snapPhone('document');
        assert.ok(await read.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        const scroll=await read.evaluate(el=>{el.scrollTop=100;return el.scrollTop});
        await page.waitForTimeout(80);
        await click('Page layout');
        await snapPhone('page');
        await click('Read');
        await page.waitForTimeout(100);
        assert.equal(await read.evaluate(el=>el.scrollTop),scroll);
        assert.equal(await page.getByRole('link',{name:'Download original'}).getAttribute('href'),'/guide');
        if (width===390) {
          await click('Comment on document');
          await page.getByPlaceholder('Add a comment…').fill('Keep the timings in the guide.');
          await click('Add to chat');
          await click('Remove artifact comment');
          assert.equal(docComments[0].sourceVersion,'v2');
          assert.equal(await page.evaluate(()=>window.turns.length),1);
        } else await click('Back to chat');
        await snapPhone('ready');
        const openDeck=async()=>{
          await page.locator('main').getByRole('button',{name:/Team workshop/}).click();
          if(width===390 && previewRequests===0) await click('Retry preview');
          await page.locator('.artifact-pdf-text span').first().waitFor({state:'attached'});
        };
        await openDeck();
        assert.equal(await page.getByRole('link',{name:'Download original'}).getAttribute('href'),'/download');
        await page.getByText('Slide 1 of 2').waitFor();
        await snapPhone('slides');
        const cdp=await page.context().newCDPSession(page);
        const touch=(type,x)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x?[{x,y:150}]:[]});
        await touch('touchStart',width-40);
        await touch('touchMove',width-140);
        await touch('touchEnd');
        await page.getByText('Slide 2 of 2').waitFor();
        await click('Expand slide');
        await click('Fit width');
        await click('Slide 1');
        await click('Next slide');
        await page.getByText('Slide 2 of 2').waitFor();
        await page.setViewportSize({width:768,height});
        await page.getByRole('group',{name:'Slide controls'}).waitFor();
        assert.equal(await page.getByLabel('Slide number',{exact:true}).inputValue(),'2');
        await page.setViewportSize({width,height});
        await page.getByText('Slide 2 of 2').waitFor();
        assert.equal(previewRequests,1);
        await click('Back to chat');
        await openDeck();
        await page.getByText('Slide 2 of 2').waitFor();
        await page.getByText('Slide text',{exact:true}).click();
        await snapPhone('text');
        await click('Comment on slide 2');
        await page.getByPlaceholder('Add a comment…').fill('Show an example before switching roles.');
        await snapPhone('comment');
        await click('Add to chat');
        await page.getByRole('button',{name:'Remove artifact comment'}).waitFor();
        assert.equal(comments[0].pageNumber,2);
        assert.equal(comments[0].renderVersion,'render1');
        assert.equal(await message.inputValue(),'Keep this draft.\n');
        assert.equal(await page.evaluate(()=>window.turns.length),1);
        await page.setViewportSize({width:768,height});
        await page.getByText(/due for deletion soon/).first().waitFor();
        await page.setViewportSize({width,height});await expectPhone();
        await snapPhone('feedback');
        assert.equal(await page.getByRole('button',{name:'Show more',exact:true}).count(),0);
        await click('Send message');
        await page.waitForFunction(()=>window.turns.length===2);
        const attached=await page.evaluate(()=>window.turns[1].artifactComments);
        assert.equal(attached.length,1);
        assert.equal(attached[0].pageNumber,2);
        if(width===390){
          await page.evaluate(()=>window.expired());
          const expired=page.locator('main').getByRole('button',{name:/Old guide/});
          await expired.waitFor();
          assert.ok(await expired.isDisabled());
        }
        await message.fill('Keep after stop.');await click('Stop generation');
        await page.getByRole('button',{name:'Send message'}).waitFor();
        assert.equal(await message.inputValue(),'Keep after stop.');
      }
      assert.deepEqual(errors,[]);
      console.log('Passed phone phase',phase,width,height);
      await page.close();
    }
  } finally {await browser.close()}
}
module.exports = run;
if (require.main === module) run().catch(e=>{console.error(e);process.exitCode=1})
