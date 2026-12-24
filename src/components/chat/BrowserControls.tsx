'use client';

import { useEffect, useState } from 'react';
import CloudSignIns from './CloudSignIns';
import BackgroundComparison from './BackgroundComparison';
import { Globe } from 'lucide-react';
import { browserMode } from '@/lib/browser/routing';
import type { BrowserMode } from '@/types/browser';
import type { ChatPreferences } from '@/types/stream';

type Settings = {profiles?:boolean; history?:boolean; background?:boolean; enabled: boolean; auto: boolean; desktop: boolean; cloud: boolean};
type Site = {origin:string; state:'pending'|'once'|'minutes'; expires?:number};
type Pair = {id:string; code:string; until?:number; site?:Site};
type Share = { id: string; threadId: string } & (
  | { phase: 'pending'; code: string; until: number; site?:Site; target?:string }
  | { phase: 'active'; origin: string; expires: number; temporary?:string }
  | { phase: 'stopped' }
);

async function desktop<T>(action: string, threadId?: string | null, id?: string, details?:{origin:string;choice?:string}): Promise<T> {
  const response = await fetch('/api/browser-sessions/desktop', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action,threadId,id,...details}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Desktop connection unavailable.');
  return result;
}

export async function requestDesktopPair(threadId:string, target?:string) {
  const data = await desktop<Pair>('pair',threadId,undefined,target ? {origin:target} : undefined);
  return {...data, threadId, target, phase:'pending' as const, until:data.until ?? Date.now()+15*60_000};
}

// The composer stays mounted even when the phone options drawer closes.
// A pairing ID pauses public search immediately, but only status can confirm a live share.
export function useDesktopShare(threadId: string | null, grant?: string) {
  const [share, setShare] = useState<Share>();
  const current = share && share.threadId === threadId && share.id === grant ? share : undefined;
  useEffect(() => {
    if (!threadId || !grant) {
      setShare(undefined);
      return;
    }
    if (current?.phase === 'stopped') return;
    let cancelled = false;
    const scope = { id: grant, threadId };
    const pending = current?.phase === 'pending';
    const active = current?.phase === 'active';
    const deadline = pending ? current.until : active ? current.expires : undefined;
    let timer: ReturnType<typeof setTimeout>;
    function stop() {
      cancelled = true;
      clearTimeout(timer);
      setShare({ ...scope, phase: 'stopped' });
    }
    async function poll() {
      try {
        const data = await desktop<{origin:string; expires:number; pending?:boolean; site?:Site; temporary?:string}>('status', scope.threadId, scope.id);
        if (cancelled) return;
        if (data.pending && pending) {
          if (data.site && (current.site?.state!==data.site.state || current.site.origin!==data.site.origin)) {
            setShare({...current,site:data.site});
          } else timer=setTimeout(poll,2000);
          return;
        }
        if (!data.origin || !Number.isFinite(data.expires) || data.expires <= Date.now()) return stop();
        setShare({ ...scope, phase: 'active', origin: data.origin, expires: data.expires, temporary:data.temporary });
      } catch {
        if (cancelled) return;
        if (!pending || Date.now() >= current.until) return stop();
        timer = setTimeout(poll, 2500);
      }
    }
    const expiry = deadline && setTimeout(stop, Math.max(0, deadline - Date.now()));
    if (active) timer = setTimeout(poll, 8000);
    else void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (expiry) clearTimeout(expiry);
    };
  }, [current, grant, threadId]);

  const label = current?.phase === 'active' ? 'Tab sharing active'
    : current?.phase==='pending' && current.site?.state==='pending' ? 'Website approval needed'
    : current?.phase === 'stopped' ? 'Tab sharing stopped' : 'Waiting for tab approval';
  return { current, setShare, label };
}

// Keep approval available outside the collapsible tools drawer, including on mobile.
export function DesktopApproval({sharing,cancel}: {
  sharing:ReturnType<typeof useDesktopShare>; cancel:()=>void;
}) {
  const {current,setShare}=sharing;
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  if (current?.phase!=='pending') return null;
  const pair=current;
  const site=pair.site;
  const waiting=site?.state==='pending';
  async function decide(choice:'once'|'minutes'|'deny') {
    if (!site || busy) return;
    setBusy(true);
    try {
      const data=await desktop<{site?:Site;denied?:boolean}>('decideSite',pair.threadId,pair.id,{origin:site.origin,choice});
      if (data.denied) { cancel(); return; }
      setShare(previous=>previous?.id===pair.id && previous.phase==='pending' ? {...previous,site:data.site} : previous);
      setNotice('');
    } catch { setNotice('Approval unavailable. Check the policy or start a new share.'); }
    finally { setBusy(false); }
  }
  return <section aria-label="Desktop access" className="mb-2 max-h-[35dvh] space-y-2 overflow-auto rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-800 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <strong>{waiting ? 'Website access requested' : 'Connect your Desktop tab'}</strong>
      {(site || pair.target) && <span className="break-all font-mono text-xs">{site?.origin ?? pair.target}</span>}
    </div>
    <p className="text-xs">Pairing {pair.id.slice(0,8)} · 15-minute link expires at {new Date(pair.until).toLocaleTimeString()}.</p>
    {waiting ? <>
      <p>{pair.target==='https://www.facebook.com' ? 'Compare reviewed Marketplace listings' : 'Read the snapshot you review in the companion'} in this conversation only. Permitted scrolling stays in that tab. No messages or purchases.</p>
      <p className="text-xs text-slate-600">Allow once covers one task for up to 5 minutes after you share. Access ends on disconnect or expiry.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="rounded-lg bg-blue-700 px-3 py-2 text-white" onClick={()=>decide('once')}>Allow once</button>
        <button type="button" disabled={busy} className="rounded-lg border px-3 py-2" onClick={()=>decide('minutes')}>Allow for 15 minutes</button>
        <button type="button" disabled={busy} className="px-3 py-2 text-red-700" onClick={()=>decide('deny')}>Deny</button>
      </div>
    </> : <>
      {site?.state==='once' && <p>Approved for one task. The five-minute timer starts when you confirm sharing.</p>}
      {site?.state==='minutes' && site.expires && <p>Temporary access approved until {new Date(site.expires).toLocaleTimeString()}. Confirm the reviewed snapshot in the companion.</p>}
      {pair.target==='https://www.facebook.com' && <p>Run the Marketplace search in the companion and review the listings before sharing.</p>}
      <p className="text-xs">Keep AI Assistant chat open and signed in to this account in Chrome or Edge. Choose “Share reviewed snapshot” in the companion and check the pairing number. Use the private link below if needed. {pair.target && 'Your request resumes automatically if the draft stays unchanged.'}</p>
      <button type="button" className="mr-4 rounded-lg border px-3 py-2" onClick={async()=>{
        try { await navigator.clipboard.writeText(location.origin+'/chat#pair='+pair.code); setNotice('Copied'); }
        catch { setNotice('Clipboard unavailable. Allow clipboard access and try again.'); }
      }}>Copy pairing link</button>
      <button type="button" className="underline" onClick={async()=>{
        try { await desktop('revoke',pair.threadId,pair.id); } catch { setNotice('Check the companion to confirm sharing has stopped.'); }
        cancel();
      }}>Cancel pairing</button>
    </>}
    {notice && <span className="ml-2 text-xs" role="status">{notice}</span>}
  </section>;
}

export default function BrowserControls({threadId, preferences, change, disabled, onOpen, sharing}: {
  sharing: ReturnType<typeof useDesktopShare>;
  onOpen?: (sessionId:string) => void;
  threadId: string | null; preferences: ChatPreferences; change: (value: ChatPreferences) => void; disabled: boolean;
}) {
  const [settings,setSettings] = useState<Settings>();
  const [sessions,setSessions] = useState<{id:string;provider:string;origin:string;createdAt:string;expired:boolean}[]>();
  const {current, setShare} = sharing;
  const pair = current?.phase === 'pending' ? current : undefined;
  const origin = current?.phase === 'active' ? current.origin : undefined;
  const [pairing, setPairing] = useState(false);
  const [notice,setNotice] = useState('');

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
  const disconnectButton = grant && <button type="button" className="underline" onClick={disconnect}>Disconnect</button>;
  if (failed) return <span role="alert" className="text-xs text-amber-800">Browser settings unavailable.
    <button type="button" className="ml-1 underline" onClick={()=>setReload(v=>v+1)}>Retry</button> {disconnectButton}</span>;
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
  if (!browsing) return <>{background}{signIns}{disconnectButton}</>;
  async function begin() {
    if (!threadId || pairing) return;
    setPairing(true);
    try {
      const data = await requestDesktopPair(threadId);
      setShare(data);
      setNotice('');
      change({...preferences,desktopGrant:data.id});
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Unable to pair.'); }
    finally { setPairing(false); }
  }
  async function disconnect() {
    try {
      await desktop('revoke',threadId,grant);
    } catch {
      setNotice('Check the extension window to confirm sharing has stopped.');
    }
    setShare(undefined);
    change({...preferences,desktopGrant:undefined,browserMode:'off'});
  }
  return <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
    <Globe size={15} aria-hidden/>
    <label>Interactive browser
      <select className="ml-1 rounded-md border border-slate-200 bg-white px-2 py-1" value={mode}
        disabled={disabled || pairing || !!grant}
        onChange={e=>{ setNotice(''); change({...preferences,browserMode:e.target.value as BrowserMode}); }}>
        {settings.auto && <option value="auto">Auto</option>}
        {settings.desktop && <option value="desktop">Desktop</option>}
        {settings.cloud && <option value="cloud">Cloud</option>}
        <option value="off">Off</option>
      </select>
    </label>
    <span>{grant ? 'Disconnect to resume public search.' : 'This setting controls page interaction. Tavily search is separate.'}</span>
    {settings.desktop && (mode==='auto' || mode==='desktop') && !grant &&
      (threadId ? <button type="button" disabled={disabled || pairing} className="font-medium text-blue-700" onClick={begin}>Share tab</button>
        : <span>Start a chat to share a tab.</span>)}
    {settings.desktop && mode === 'desktop' && !grant && !pair && <span className="w-full">
      Comparing Marketplace listings? Start a supervised search in the companion on your results page, then review the text before pairing.
    </span>}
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
    {origin && <span className="rounded bg-emerald-50 px-2 py-1 text-emerald-800">Desktop · {origin} · read only
      {current?.phase==='active' && current.temporary && ' · temporary until '+new Date(current.expires).toLocaleTimeString()}</span>}
    {origin && grant && <button type="button" className="underline" onClick={async ()=>{
      try {
        await desktop('focus',threadId,grant);
        setNotice('Approve the focus request in your browser companion.');
      } catch { setNotice('Check your companion for a pending request.'); }
    }}>Focus tab</button>}
    {disconnectButton}
    {current?.phase === 'stopped' && <span role="status" className="text-amber-800">
      Sharing stopped. Disconnect and choose Desktop to pair again.
    </span>}
    {notice && <span role="status" className="text-amber-800">{notice}</span>}
  </div>;
}
