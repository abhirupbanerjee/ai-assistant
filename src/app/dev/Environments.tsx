'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {Cloud,Monitor} from 'lucide-react';
import type {Environments} from '@/lib/dev/environments';
import type {Detail,Pin,Target} from '@/lib/dev/review';
import {syntaxLanguage} from '@/lib/dev/languages';

const panel='space-y-3 rounded-xl border border-slate-200 bg-white p-5';
const button='rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const primary='rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
const verdict:Record<string,string>={
  applied:'Local change applied.',stale:'A file changed. Review again.',failed:'Build, syntax check or test failed.',
  built:'Python bytecode built.',tested:'Python tests passed.',
  passed:'No syntax errors detected.',issues:'The parser reported a syntax issue.',
  unavailable:'The check could not be completed.',expired:'Request expired.',declined:'Declined in the terminal.',
};
async function api<T>(body?:object):Promise<T> {
  const res=await fetch('/api/dev/environments',{cache:'no-store',...(body?{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }:{})});
  const data=await res.json();
  if (!res.ok) throw Error(data.error || 'Dev environment unavailable.');
  return data;
}

export function DesktopPanel({context}:{context:string}) {
  const [data,set]=useState<Environments>();
  const [code,reveal]=useState('');
  const [confirmation,enter]=useState('');
  const [busy,lock]=useState(false);
  const [error,warn]=useState('');
  const epoch=useRef(0);
  const session=data?.session;
  const refresh=useCallback(async()=>{
    const ticket=++epoch.current;
    try {
      const state=await api<Environments>();
      if (ticket!==epoch.current) return;
      if (!state.desktop || state.context!==context) throw Error();
      if (state.session?.state!=='pairing') reveal('');
      set(state);
    } catch {
      if (ticket===epoch.current) {
        reveal('');set(undefined);warn('Desktop status unavailable. Refresh Dev to check access.');
      }
    }
  },[context]);
  useEffect(()=>{
    void refresh();
    const poll=()=>{if (!document.hidden) void refresh();};
    const timer=setInterval(poll,session?4000:30000);
    document.addEventListener('visibilitychange',poll);
    return ()=>{epoch.current++;clearInterval(timer);document.removeEventListener('visibilitychange',poll);};
  },[refresh,!!session]);
  async function act(action:string) {
    lock(true);warn('');epoch.current++;
    try {
      const result=await api<{code?:string}>({context,action,id:session?.id,confirmation:action==='confirm'?confirmation:undefined});
      reveal(result.code || '');enter('');
    } catch (e) {warn(e instanceof Error?e.message:'Refresh Dev to check the session.');}
    finally {await refresh();lock(false);}
  }
  return <section className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Monitor size={19}/> Desktop · Local only</h2>
      <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold">
        {session?session.state==='pairing'?'Awaiting agent':session.online?'Connected':'Waiting for agent':data?'Not paired':'Checking access'}
      </span>
    </div>
    <p>Approve a Linux directory in the terminal. Choose a file there for each syntax check. Dev receives only the outcome. No file, path or project is uploaded.</p>
    {data?.changes && <p>For local edits and Python jobs, start the agent with <code>--changes</code>. Choose the operation and approve it in your terminal. No Git actions.</p>}
    {!session && data && <button className={primary} disabled={busy} onClick={()=>void act('start')}>Pair desktop</button>}
    {session && <>
      {session.state==='pairing' && <div className="space-y-2">
        <p>From the installed agent folder, run this command with your project directory. Paste the one-time code at the hidden prompt.</p>
        <code className="block break-all rounded bg-slate-900 p-3 text-white">python3 -I -B desktop.py {location.origin} /path/to/project</code>
        {code?<code aria-label="One-time pairing code" className="block select-all break-all rounded bg-indigo-50 p-3 text-indigo-900">{code}</code>:
          <p>The code is hidden after a reload. Disconnect and pair again if needed.</p>}
      </div>}
      {session.state==='confirming' && <div className="flex flex-wrap items-end gap-2">
        <label>Number displayed by your terminal<input className="mt-1 block rounded-lg border p-2" inputMode="numeric" autoComplete="off"
          maxLength={6} value={confirmation} onChange={e=>enter(e.target.value)}/></label>
        <button className={primary} disabled={busy || !/^\d{6}$/.test(confirmation)} onClick={()=>void act('confirm')}>Confirm pairing</button>
      </div>}
      {session.state==='ready' && <button className={primary} disabled={busy || !session.online} onClick={()=>void act('request')}>{data?.changes?'Request local action':'Request local check'}</button>}
      {session.state==='queued' && <p role="status">Choose a relative file path in the terminal within two minutes, or press Enter there to decline.</p>}
      {session.state==='running' && <p role="status">Checking locally…</p>}
      {session.result && <p role="status">Last desktop result · {verdict[session.result]}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-slate-600">Expires {new Date(session.expires).toLocaleString()}</span>
        <button className={button} disabled={busy} onClick={()=>void act('disconnect')}>Disconnect</button>
      </div>
    </>}
    {error && <p role="alert" className="text-rose-800">{error}</p>}
  </section>;
}

export function SandboxCheck({query,detail,destination}:{destination:string;query:Target & Pin & {context:string};detail:Detail}) {
  const [reviewing,open]=useState(false);
  const [busy,lock]=useState(false);
  const [message,report]=useState('');
  const language=syntaxLanguage(detail.path);
  const available=language && detail.current!==null && !detail.redacted;
  async function run() {
    lock(true);report('');
    try {
      const result=await api<{status:string}>({...query,action:'cloud',approved:true,path:detail.path});
      report(verdict[result.status]);
    } catch (e) {report(e instanceof Error?e.message:'Sandbox unavailable.');}
    finally {lock(false);open(false);}
  }
  return <section className={panel}>
    <h3 className="flex items-center gap-2 font-semibold"><Cloud size={18}/> Cloud sandbox</h3>
    {!available?<p>Choose a supported current file without masked lines.</p>:reviewing?<>
      <p className="break-all">Send only {detail.path} from revision {detail.head} to {destination} for a {language} syntax check?</p>
      <p>The isolated process has no network or project credentials. It exits within five seconds. No build or project code runs.</p>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy} onClick={()=>void run()}>{busy?'Checking…':'Approve cloud check'}</button>
        <button className={button} disabled={busy} onClick={()=>open(false)}>Cancel</button>
      </div>
    </>:<button className={button} onClick={()=>{report('');open(true);}}>Review cloud check</button>}
    {message && <p role="status">{message}</p>}
  </section>;
}
