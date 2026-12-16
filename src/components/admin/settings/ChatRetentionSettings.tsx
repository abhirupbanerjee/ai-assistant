'use client';

import { useEffect, useState } from 'react';
import { defaults, validPolicy, type Policy, type AdminView, type Impact } from '@/lib/retention-policy';

const endpoint='/api/admin/settings/chat-retention';
const control='rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-50';
const primary='rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const date=(value:string)=>new Date(value).toLocaleString();
type Preview = {token:string; counts:Impact; grace:boolean};

async function request(url:string, init?:RequestInit) {
  const response=await fetch(url,{...init,cache:'no-store'});
  const data=await response.json();
  if (!response.ok) throw Error(data.error || 'Could not load retention settings.');
  return data;
}

export default function ChatRetentionSettings({auditOnly=false,initialScope}:{auditOnly?:boolean;initialScope?:string|null}) {
  const [scope,setScope]=useState<number|undefined>(initialScope && /^\d+$/.test(initialScope) ? Number(initialScope) : undefined);
  const [view,setView]=useState<AdminView>();
  const [form,setForm]=useState<Policy>(defaults);
  const [preview,setPreview]=useState<Preview>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [version,reload]=useState(0);

  useEffect(()=>{
    const controller=new AbortController();
    setError('');
    setView(undefined);
    setPreview(undefined);
    request(endpoint+(scope===undefined?'':'?scope='+scope),{signal:controller.signal})
      .then((result:AdminView)=>{
        if (controller.signal.aborted) return;
        const {revision,graceUntil,...settings}=result.policy;
        setView(result);
        setForm(settings);
      }).catch(e=>{if (!controller.signal.aborted) setError(e.message);});
    return ()=>controller.abort();
  },[scope,version]);

  function change(patch:Partial<Policy>) {
    setPreview(undefined);
    setError('');
    setNotice('');
    setForm({...form,...patch});
  }

  async function submit(action:'preview'|'save') {
    if (!view || busy || !validPolicy(form) || (action==='save' && !preview)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,scope:view.scope,revision:view.policy.revision,policy:form,token:preview?.token})});
      if (action==='preview') setPreview(data);
      else {
        setNotice('Policy saved. '+(form.enabled?'Automatic cleanup is scheduled for categorized chats.':'Automatic cleanup is off.'));
        setScope(view.scope);
        reload(n=>n+1);
      }
    } catch (e) {
      setPreview(undefined);
      setError(e instanceof Error?e.message:'Could not save changes.');
    } finally {setBusy(false);}
  }

  function days(key:'uncategorizedDays'|'categorizedDays'|'warningDays',label:string) {
    return <label className="block font-medium">{label}
      <span className="mt-1 flex items-center gap-2 font-normal">
        <input type="number" min={1} max={365} step={1} aria-label={label} className={control+' w-28'}
          value={form[key] || ''} onChange={e=>change({[key]:Number(e.target.value)})}/> days
      </span>
    </label>;
  }

  return <section className="space-y-5 rounded-xl border bg-white p-5 text-sm text-slate-800">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{auditOnly?'Chat retention audit':'Chat Retention'}</h2>
      {view && <select aria-label="Retention workspace" disabled={busy} className={control+' max-w-full'} value={view.scope}
        onChange={e=>{setScope(Number(e.target.value));setNotice('');}}>
        {view.workspaces.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
      </select>}
    </div>
    {error && <p role="alert" className="text-red-700">{error} <button className="underline" onClick={()=>reload(n=>n+1)}>Reload</button></p>}
    {notice && <p role="status" className="text-teal-800">{notice}</p>}
    {!error && !view && <p role="status">Loading retention settings…</p>}
    {view && !auditOnly && <>
      <div className="space-y-1 rounded-lg bg-slate-50 p-4">
        <p className="font-semibold">Automatic deletion for categorized chats is {view.policy.enabled?'on':'off'}{view.policy.enabled!==form.enabled?' until you save':''}</p>
        <p>{view.scope===0?'This policy covers all accounts’ chats without a workspace.':'This policy applies to all members of the selected workspace.'} Each chat uses the time since its last activity. A single category link makes it categorized.</p>
        {view.policy.graceUntil && Date.parse(view.policy.graceUntil)>Date.now() && <p>Grace period ends {date(view.policy.graceUntil)}.</p>}
      </div>
      <fieldset className="space-y-4" disabled={busy}>
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={form.enabled} onChange={e=>change({enabled:e.target.checked})}/>Automatically delete inactive categorized chats
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          {days('uncategorizedDays','Uncategorized chats · manual review')}
          {days('categorizedDays','Categorized chats · automatic')}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={form.protectPinned} onChange={e=>change({protectPinned:e.target.checked})}/>Protect pinned categorized chats
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={form.notify} onChange={e=>change({notify:e.target.checked})}/>Show advance warnings in Chat
        </label>
        {form.notify && days('warningDays','Warning period')}
        <p className="text-slate-600">Enter whole days from 1 to 365. Owners can review and manually delete eligible uncategorized chats even when automatic deletion is off. Pinned uncategorized chats, shared chats and ongoing work are protected. Automatic cleanup runs daily.</p>
        <button type="button" className={control} disabled={!validPolicy(form)} onClick={()=>void submit('preview')}>Preview affected chats</button>
      </fieldset>
      {preview && <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50 p-4" aria-live="polite">
        <h3 className="font-semibold">Retention preview</h3>
        <p>{view.workspaces.find(w=>w.id===view.scope)?.name} · Counts show chats past each limit today, before any grace period. Protected chats include all ages.</p>
        <dl className="grid gap-2 sm:grid-cols-3">
          {(['uncategorized','categorized','protected'] as const).map(k=><div className="rounded-lg bg-white p-3" key={k}>
            <dt>{{uncategorized:'Manual review only',categorized:'Categorized',protected:'Protected'}[k]}</dt><dd className="text-xl font-semibold">{preview.counts[k]}</dd>
          </div>)}
        </dl>
        {preview.grace && <p className="font-medium">Saving starts a seven-day grace period. No automatic deletions will occur during that time.</p>}
        {form.enabled ? <p className="text-red-800">Only categorized chats will be deleted automatically. Deletion is permanent. {!form.protectPinned && 'Pinned chats are included.'}</p> :
          <p>Automatic deletion will remain off until enabled.</p>}
        <button type="button" disabled={busy} className={primary} onClick={()=>void submit('save')}>Save policy</button>
      </div>}
    </>}
    {view && <div className="space-y-2 border-t pt-4">
      <h3 className="font-semibold">Recent retention activity</h3>
      {!view.audit.length && <p>No changes or cleanup runs yet.</p>}
      {view.audit.map((entry,i)=><div className="border-b pb-2" key={i}>
        <p className="font-medium">{entry.event} · {date(entry.created)}</p>
        <p className="break-words text-slate-600">{entry.actor || 'System'} · {entry.details}{(entry.event==='Automatic cleanup' || entry.event==='Manual cleanup')?' · '+entry.deleted:''}</p>
      </div>)}
    </div>}
  </section>;
}
