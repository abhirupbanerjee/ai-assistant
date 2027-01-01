// Render the actual chat panel group and canvas hook with no account or network.
const {build} = require('esbuild');
const {chromium} = require('playwright');
const assert = require('node:assert/strict');

async function smoke() {
  const mocks = {
    '@/hooks/useChatRun':'export const rememberThread=()=>{}, returningThread=()=>null;',
    '@/components/chat/DesktopChat':'export const useDesktopChat=()=>false;',
    '@/components/mobile/PhoneChat':'export const usePhoneChat=()=>false;',
    'next/navigation':'export const useSearchParams=()=>new URLSearchParams();',
    'next-auth/react':'export const useSession=()=>({});',
    '@/hooks/useMediaQuery':'export const useIsMobile=()=>false;',
    '@/hooks/useSwipeGesture':'export const useSwipeGesture=()=>{};',
    '@/contexts/MobileMenuContext':'export const MobileMenuProvider=({children})=>children, useMobileMenuOptional=()=>null;',
    '@/components/ErrorBoundary':'export const ErrorBoundary=({children})=>children;',
    '@/components/chat/ChatWindow':`export default function Chat({activeThread,onThreadCreated,onBrowserSessionStarted,browserSessionId}){
      if(!activeThread) return <button onClick={()=>onThreadCreated({id:'one'})}>Select chat</button>;
      return <button onClick={()=>onBrowserSessionStarted('selected')}>{browserSessionId || 'Open'}</button>}`,
    '@/components/chat/viewers/BrowserSessionViewer':'export default ({onClose})=><button onClick={onClose}>Hide</button>;',
  };
  const result=await build({
    stdin:{contents:`import {createRoot} from 'react-dom/client';
      import Chat from './src/components/layout/ChatWorkspace';
      window.fetch=async()=>new Response(null,{status:404});
      createRoot(document.body).render(<Chat visible scope="sample" onThreadChange={()=>{}}/>);`,resolveDir:process.cwd(),loader:'tsx'},
    plugins:[{name:'chat-fixtures',setup(builder) {
      builder.onResolve({filter:/^(next\/navigation|next-auth\/react|@\/(components|contexts|hooks)\/)/},args=>{
        if(args.path!=='@/hooks/useCanvasState' && args.path!=='@/components/reviews/Chat') return {path:args.path,namespace:'fixture'};
      });
      builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({
        contents:mocks[args.path] || 'export default ()=>null;',loader:'tsx',resolveDir:process.cwd(),
      }));
    }}],
    bundle:true,jsx:'automatic',write:false,tsconfig:'tsconfig.json',define:{'process.env.NODE_ENV':'"production"'},
  });
  const browser=await chromium.launch({executablePath:process.env.TEST_CHROMIUM_PATH});
  try {
    for(const width of [928,1156,1280]) {
      const page=await browser.newPage({viewport:{width,height:720}});
      page.setDefaultTimeout(5000);
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.setContent('<style>body{margin:0}.hidden{display:none}.flex-col{height:720px;flex-direction:column}.flex{display:flex}.flex-1{flex:1}</style><body></body>');
      await page.addScriptTag({content:result.outputFiles[0].text});
      const panel=page.locator('[data-panel-id="artifacts-panel"]');
      const panelWidth=async()=>Math.round((await panel.boundingBox()).width);
      const click=name=>page.getByRole('button',{name,exact:true}).click();
      await panel.waitFor({state:'attached'});
      assert.equal(await panel.isVisible(),false);
      await click('Select chat');
      await panel.waitFor();
      await page.waitForFunction(()=>Math.abs(document.querySelector('[data-panel-id="artifacts-panel"]').getBoundingClientRect().width-56)<3);
      const before=await panelWidth();
      await click('Open');
      await page.getByText('selected',{exact:true}).waitFor();
      await page.waitForFunction(()=>document.querySelector('[data-panel-id="artifacts-panel"]').getBoundingClientRect().width>innerWidth*0.5);
      const opened=await panelWidth();
      await click('Hide');
      await page.getByText('Open',{exact:true}).waitFor();
      await page.waitForFunction(()=>document.querySelector('[data-panel-id="artifacts-panel"]').getBoundingClientRect().width<60);
      const after=await panelWidth();
      assert.ok(Math.abs(after-before)<2);
      assert.deepEqual(errors,[]);
      console.log({width,before,opened,after});
      await page.close();
    }
  } finally { await browser.close(); }
}
smoke().catch(e=>{console.error(e);process.exitCode=1;});
