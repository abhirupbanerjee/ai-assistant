'use client';

import { useEffect, useState } from 'react';
import CloudSignIns from './CloudSignIns';
import BackgroundComparison from './BackgroundComparison';
import { Globe } from 'lucide-react';
import { browserMode } from '@/lib/browser/routing';
import type { BrowserMode } from '@/types/browser';
import type { ChatPreferences } from '@/types/stream';

type Settings = {profiles?:boolean; history?:boolean; background?:boolean; enabled: boolean; auto: boolean; desktop: boolean; cloud: boolean};
type Pair = {id: string; code: string; until: number};

async function desktop<T>(action: string, threadId?: string | null, id?: string): Promise<T> {
  const response = await fetch('/api/browser-sessions/desktop', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action,threadId,id}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Desktop connection unavailable.');
  return result;
}

export default function BrowserControls({threadId, preferences, change, disabled, onOpen}: {
  onOpen?: (sessionId:string) => void;
  threadId: string | null; preferences: ChatPreferences; change: (value: ChatPreferences) => void; disabled: boolean;
}) {
  const [settings,setSettings] = useState<Settings>();
  const [sessions,setSessions] = useState<{id:string;provider:string;origin:string;createdAt:string;expired:boolean}[]>();
  const [pair,setPair] = useState<Pair>();
  const [origin,setOrigin] = useState('');
  const [notice,setNotice] = useState('');
  const [copy,setCopy] = useState(false);
  const mode = browserMode(preferences.browserMode, settings?.auto);
  const grant = preferences.desktopGrant;
  const [failed,setFailed] = useState(false);
  const [reload,setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setSettings(undefined);
    setFailed(false);
    desktop<Settings>('settings',threadId)
      .then(next=>{ if (current) setSettings(next); })
      .catch(()=>{ if (current) setFailed(true); });
    return ()=>{ current = false; };
  }, [threadId,reload]);
  useEffect(() => {
    if (!threadId || !grant || !settings?.enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await desktop<{origin:string}>('status',threadId,grant);
        if (cancelled) return;
        setOrigin(data.origin);
        setNotice('');
        setPair(undefined);
      } catch {
        if (cancelled) return;
        if (!pair || Date.now() >= pair.until) {
          setOrigin('');
          setPair(undefined);
          setNotice('Sharing stopped. Pair again or disconnect to change browser.');
          return;
        }
      }
      timer = setTimeout(poll,pair ? 2500 : 8000);
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pair, grant, threadId, settings?.enabled]);

  if (failed) return <span role="alert" className="text-xs text-amber-800">Browser settings unavailable.
    <button type="button" className="ml-1 underline" onClick={()=>setReload(v=>v+1)}>Retry</button></span>;
  if (!settings) return null;
  const browsing = settings.enabled && preferences.sourcePolicy?.mode !== 'selected';
  const allowStart = browsing && preferences.sourcePolicy?.webEnabled !== false && !!settings.background &&
    settings.cloud && !grant && (mode==='cloud' || mode==='auto');
  const background = threadId && (settings.history || allowStart) &&
    <BackgroundComparison key={threadId} threadId={threadId} allowStart={allowStart}
      onStarted={()=>setSettings(previous=>previous && {...previous,history:true})} />;
  const signIns=threadId && settings.profiles && onOpen && <CloudSignIns key={threadId} threadId={threadId}
    onOpen={onOpen} canOpen={browsing && preferences.sourcePolicy?.webEnabled!==false && !grant &&
      settings.cloud && (mode==='auto' || mode==='cloud') && !disabled}/>;
  if (!browsing) return <>{background}{signIns}</>;
  async function begin() {
    try {
      const data = await desktop<{id:string;code:string}>('pair',threadId);
      setPair({...data, until: Date.now()+120000});
      setCopy(false);
      setNotice('');
      change({...preferences,desktopGrant:data.id});
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Unable to pair.'); }
  }
  async function disconnect() {
    try {
      await desktop('revoke',threadId,grant);
    } catch {
      setNotice('Check the extension window to confirm sharing has stopped.');
    }
    setOrigin('');
    setPair(undefined);
    change({...preferences,desktopGrant:undefined,browserMode:'off'});
  }
  return <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
    <Globe size={15} aria-hidden/>
    <label>Interactive browser
      <select className="ml-1 rounded-md border border-slate-200 bg-white px-2 py-1" value={mode}
        disabled={disabled || !!grant}
        onChange={e=>{ setNotice(''); change({...preferences,browserMode:e.target.value as BrowserMode}); }}>
        {settings.auto && <option value="auto">Auto</option>}
        {settings.desktop && <option value="desktop">Desktop</option>}
        {settings.cloud && <option value="cloud">Cloud</option>}
        <option value="off">Off</option>
      </select>
    </label>
    <span>{grant ? 'Disconnect to resume public search.' : 'This setting controls page interaction. Tavily search is separate.'}</span>
    {settings.desktop && (mode==='auto' || mode==='desktop') && !grant &&
      (threadId ? <button type="button" disabled={disabled} className="font-medium text-blue-700" onClick={begin}>Share tab</button>
        : <span>Start a chat to share a tab.</span>)}
    {threadId && onOpen && <button type="button" className="underline" onClick={async () => {
      if (sessions) return setSessions(undefined);
      try {
        const response = await fetch('/api/browser-sessions?threadId='+encodeURIComponent(threadId));
        if (!response.ok) throw Error();
        setSessions((await response.json()).sessions);
      } catch { setNotice('Could not load browser sessions.'); }
    }}>Sessions</button>}
    {background}
    {signIns}
    {sessions && <div className="w-full rounded border bg-white p-2">
      {!sessions.length && 'No active sessions in this conversation.'}
      {sessions.map(s=><button type="button" key={s.id} disabled={s.expired}
        onClick={()=>{onOpen?.(s.id);setSessions(undefined);}}
        className="block w-full rounded p-1 text-left text-blue-700 hover:bg-slate-100 disabled:text-slate-400">
        {s.expired ? 'Expired' : 'Reopen'} · {s.provider} · {s.origin || 'Browser'} · {new Date(s.createdAt).toLocaleTimeString()}
      </button>)}
    </div>}
    {origin && <span className="rounded bg-emerald-50 px-2 py-1 text-emerald-800">Desktop · {origin} · read only</span>}
    {origin && grant && <button type="button" className="underline" onClick={async ()=>{
      try {
        await desktop('focus',threadId,grant);
        setNotice('Approve the focus request in your browser companion.');
      } catch { setNotice('Check your companion for a pending request.'); }
    }}>Focus tab</button>}
    {grant && <button type="button" className="underline" onClick={disconnect}>Disconnect</button>}
    {pair && <div className="w-full rounded-lg border bg-white p-3">
      Copy this link into the companion on the tab you want to share. It expires in two minutes. Keep the link private.
      <button type="button" className="ml-2 font-semibold text-blue-700" onClick={async ()=>{
        try { await navigator.clipboard.writeText(location.origin+'/chat#pair='+pair.code); setCopy(true); }
        catch { setNotice('Clipboard unavailable. Allow clipboard access and try again.'); }
      }}>{copy ? 'Copied' : 'Copy pairing link'}</button>
    </div>}
    {notice && <span role="status" className="text-amber-800">{notice}</span>}
  </div>;
}
