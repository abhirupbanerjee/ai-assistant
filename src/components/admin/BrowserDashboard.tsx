'use client';

import { useEffect, useState } from 'react';
import type { Dashboard } from '@/lib/browser/admin';
import { bounds, fields, pilotSettings, switches, type Settings } from '@/lib/browser/settings';

const button = 'rounded border border-blue-600 px-3 py-1.5 text-blue-700 disabled:opacity-50';
const section = 'space-y-3 rounded-lg border bg-white p-4';
const time = (value: string | number) => new Date(value).toLocaleString();
const identity = (user: number, org: number | null) => 'User ' + user + (org === null ? '' : ' · Org ' + org);

async function request(body?: object) {
  const response = await fetch('/api/admin/browser', { cache:'no-store', ...(body && {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Browser administration failed');
  return result;
}

export default function BrowserDashboard() {
  const [data,setData] = useState<Dashboard>();
  const [dirty,setDirty] = useState(false);
  const [busy,setBusy] = useState(true);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  async function refresh() {
    setBusy(true); setError(''); setMessage('');
    try { setData(await request()); setDirty(false); }
    catch (e) { setError(e instanceof Error ? e.message : 'Dashboard unavailable'); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  async function submit(action: 'save'|'terminate'|'revoke'|'cancelRun'|'stopSchedule'|'clearProfile', id?: string, generation?:number) {
    if (!data) return;
    const save = action === 'save';
    if (!window.confirm(save ? 'Apply platform-wide browser policy? Existing desktop shares will need to pair again. Changing blocked domains or threat protection ends active public Cloud sessions. Disabling Cloud or profiles, removing sites or reducing the sign-in lifetime clears affected sign-ins and ends linked sessions. Shortening retention deletes older records.' :
      action==='clearProfile' ? 'Permanently clear this remembered site and end all its linked sessions?' :
      action==='cancelRun' ? 'Cancel this run permanently? Its schedule will remain unchanged.' :
      action==='stopSchedule' ? 'Disable future runs? Existing runs will continue.' :
      action === 'revoke' ? 'Revoke this desktop share and stop its sessions?' : 'End this session and clear its temporary browser context?')) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await request(save ? { action, config:data.config, revision:data.revision, start:data.start, next:data.next } : { action,id,generation });
      const latest: Dashboard = await request();
      if (dirty && !save) {
        setData({ ...latest, revision:data.revision, config:data.config, start:data.start, next:data.next });
      } else { setData(latest); setDirty(false); }
      setMessage(save ? 'Policy saved.' : action==='cancelRun'?'Run cancelled.':action==='stopSchedule'?'Schedule disabled.':action==='clearProfile'?'Cloud sign-in cleared.':'Access ended.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed'); }
    finally { setBusy(false); }
  }
  function change(changes: Partial<Settings>) {
    if (data) { setData({ ...data, config:{...data.config,...changes} }); setDirty(true); }
  }
  return <div className="space-y-4 text-sm text-gray-800">
    <div className="flex items-center justify-between">
      <h2 className="text-xl font-semibold">Browser administration</h2>
      <button disabled={busy} className={button} onClick={() => {
        if (!dirty || window.confirm('Discard unsaved policy changes?')) void refresh();
      }}>Refresh</button>
    </div>
    {busy && <p role="status">Updating dashboard…</p>}
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
    {message && <p role="status" className="text-green-800">{message}</p>}
    {data && <>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={section}><strong>Cloud worker · {data.health.status}</strong>
          <p>Chromium · {data.health.browser ?? 'Unconfirmed'}</p>
          <p>Cloud sign-in service · {data.profilesReady?'Ready':'Unavailable or unconfigured'}</p>
          <p>Preview checks {data.health.preview ? 'supported' : 'unconfirmed'} · Layout reviews {data.health.responsive ? 'supported' : 'unconfirmed'}</p>
        </div>
        <div className={section}><strong>{data.sessions.length} active sessions</strong>
          <p>{data.shares ? data.shares.length + ' temporary desktop shares' : 'Desktop share registry unavailable'}</p>
        </div>
        <div className={section}><strong>{data.usage.reduce((n,r) => n+r.starts,0)} starts today (UTC)</strong>
          <p>Estimated cloud cost · ${(data.usage.reduce((n,r) => n+Number(r.cents),0)/100).toFixed(2)}</p>
        </div>
      </div>
      <section className={section}>
        <h3 className="font-semibold">Public website access</h3>
        <p>CHAMP, Chat comparisons and interactive Cloud browsing accept public HTTPS sites by default.
          New sites require no configuration changes.</p>
        <p>HaGeZi TIF Mini is {data.config.champThreatFeed ? 'on' : 'off'}. Use the policy settings below to manage blocked domains.</p>
      </section>
      <section className={section}>
        <h3 className="font-semibold">Active sessions and desktop shares</h3>
        <p>Ending a cloud session clears its temporary profile. Revoking a desktop share removes the shared snapshot and leaves the user’s local browser data intact.</p>
        {!data.sessions.length && !data.shares?.length && <p>No active entries to display.</p>}
        {data.sessions.map(s => <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
          <span>{s.provider} · {identity(s.user_id,s.organization_id)} · {s.state} · {s.id.slice(0,8)} · Started {time(s.created_at)}</span>
          <button className={button} disabled={busy} onClick={() => void submit('terminate',s.id)}>End session</button>
        </div>)}
        {data.shares?.map(s => <div key={s.handle} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
          <span>{identity(s.user,s.org)} · {s.origin} · Expires {time(s.expires)}</span>
          <button className={button} disabled={busy} onClick={() => void submit('revoke',s.handle)}>Revoke share</button>
        </div>)}
      </section>
      {!!data.profiles?.length && <section className={section}>
        <h3 className="font-semibold">Cloud sign-ins</h3>
        <p>Clear a site to revoke its saved sign-in and end its linked sessions.</p>
        {data.profiles.map(p=><div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
          <span className="break-all">{identity(p.user_id,p.organization_id)} · {p.origin} · {p.consent_at?'Saved':'Awaiting consent'} · Expires {time(p.expires_at)}</span>
          <button className={button} disabled={busy} onClick={()=>void submit('clearProfile',p.id)}>Clear site</button>
        </div>)}
      </section>}
      {data.tasks && <section className={section}>
        <h3 className="font-semibold">Background tasks · Worker {data.tasks.summary.online?'online':'offline'}</h3>
        <p>{data.tasks.summary.queued} queued · Oldest queued run {data.tasks.summary.age}s · {data.tasks.summary.failures} failures in 24h</p>
        <p>Runs created in the last 24h · {data.tasks.summary.attempts} attempts · {data.tasks.summary.cents}¢ estimated</p>
        <details>
          <summary className="cursor-pointer font-medium">Active runs and schedules ({data.tasks.items.length})</summary>
          {data.tasks.items.map(item=><div key={item.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <span>{identity(item.user_id,item.organization_id)} · {item.scheduled?'Schedule':item.state} · {item.id.slice(0,8)}</span>
            <button className={button} disabled={busy}
              onClick={()=>void submit(item.scheduled?'stopSchedule':'cancelRun',item.id,item.generation)}>
              {item.scheduled?'Disable schedule':'Cancel run'}
            </button>
          </div>)}
        </details>
        <details>
          <summary className="cursor-pointer font-medium">Recent interventions and rejected requests</summary>
          {!data.tasks.audit.length && <p>No recent activity.</p>}
          {data.tasks.audit.map((entry,index)=><p key={index} className="mt-2 border-t pt-2">
            {time(entry.created_at)} · {identity(entry.actor,entry.organization_id)} · {entry.operation} · {entry.outcome}
            {entry.target && ' · '+entry.target.slice(0,8)}
          </p>)}
        </details>
      </section>}
      <details className={section}>
        <summary className="cursor-pointer font-semibold">Platform policy and limits {dirty && '· Unsaved'}</summary>
        <form onSubmit={e => { e.preventDefault(); void submit('save'); }}>
          <fieldset disabled={busy} className="space-y-4">
            <div className="space-y-2 rounded-lg bg-gray-50 p-3">
              <strong>Prepare a pilot</strong>
              <p>These buttons select settings for review. Saving applies the changes platform-wide and resets desktop shares.</p>
              <p><button type="button" className={button} onClick={() => change(pilotSettings.dev)}>Select Dev settings</button>
                {' '}Project reviews, file changes, private websites and audits. Existing permissions stay selected.</p>
              <p><button type="button" className={button} onClick={() => change(pilotSettings.champ)}>Select Champ settings</button>
                {' '}Background comparisons, schedules and Champ reports. CHAMP accepts public HTTPS sites by default.</p>
              {data.config.backgroundEnabled && (!data.start || !data.next || !data.config.cloudEnabled ||
                !data.tasks?.summary.online) &&
                <p className="text-amber-800">Check both browser tools, Cloud and the task worker before starting a background run.</p>}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {(['start','next'] as const).map(k => <label key={k}><input type="checkbox" checked={data[k]}
                onChange={e => { setData({...data,[k]:e.target.checked}); setDirty(true); }} /> {k === 'start' ? 'Enable browser starts' : 'Enable continuations and desktop pairing'}</label>)}
              {(Object.keys(switches) as (keyof typeof switches)[]).map(k => <label key={k}><input type="checkbox" checked={data.config[k]}
                onChange={e => change({[k]:e.target.checked})} /> {switches[k]}</label>)}
            </div>
            <p>Block a domain and all its subdomains across CHAMP, Chat comparisons and interactive Cloud browsing.
              The <a className="underline" href="https://github.com/hagezi/dns-blocklists#tifmini" target="_blank" rel="noreferrer">HaGeZi TIF Mini</a> subscription
              is enabled by default. It checks domains locally and refreshes every eight hours during use.</p>
            <p>Desktop shares, saved sign-ins and Dev references have separate host restrictions. Layout reviews use the isolated preview worker and its own host list, and require Cloud and screenshots. Release verification remains independent.</p>
            {(Object.keys(fields) as (keyof typeof fields)[]).map(k => <label className="block" key={k}>{fields[k]}
              <input className="block w-full rounded border p-2" value={data.config[k]} maxLength={8192} onChange={e => change({[k]:e.target.value})} /></label>)}
            <details><summary className="cursor-pointer">Block additional categories ({data.config.blockedCategories.length})</summary>
              <p>Existing category tool restrictions still apply.</p>
              {data.categories.map(c => <label key={c.id} className="block"><input type="checkbox" checked={data.config.blockedCategories.includes(c.id)}
                onChange={e => change({blockedCategories:e.target.checked ? [...data.config.blockedCategories,c.id] : data.config.blockedCategories.filter(id => id !== c.id)})} /> {c.name}</label>)}
            </details>
            <div className="grid gap-3 md:grid-cols-2">
              {(Object.keys(bounds) as (keyof typeof bounds)[]).map(k => <label key={k}>{bounds[k][0]}
                <input className="block w-full rounded border p-2" required type="number" min={bounds[k][1]} max={bounds[k][2]}
                  value={data.config[k]} onChange={e => change({[k]:Number(e.target.value)})} /></label>)}
            </div>
            <p>Limits reset at midnight UTC. Users without an organization have individual limits. The budget reserves the configured estimate at launch, including failed launches. Model token charges are separate.</p>
            <button className={button} disabled={!dirty}>Save browser policy</button>
          </fieldset>
        </form>
      </details>
      <details className={section}><summary className="cursor-pointer font-semibold">Daily usage by organization</summary>
        {!data.usage.length && <p>No starts today.</p>}
        {data.usage.map(row => <p key={row.bucket}>{row.bucket > 0 ? 'Org '+row.bucket : 'User '+(-row.bucket)} · {row.starts} starts · ${(Number(row.cents)/100).toFixed(2)} estimated</p>)}
      </details>
      <section className={section}>
        <h3 className="font-semibold">Recent activity · latest 150 events</h3>
        <div className="max-h-96 overflow-auto" role="region" tabIndex={0} aria-label="Recent browser activity">
          <p className="admin-scroll-hint hidden text-xs text-gray-500">Scroll sideways for all columns</p>
          <table className="w-full whitespace-nowrap text-left text-xs">
            <thead className="sticky top-0 bg-gray-100"><tr>{['Time','Actor','Provider','Session','Origin','Action','Outcome','Duration'].map(label => <th className="p-2" key={label}>{label}</th>)}</tr></thead>
            <tbody>{data.events.map(row => <tr key={row.id} className="border-b">
              {[time(row.created_at),identity(row.user_id,row.organization_id),row.provider,row.session_id?.slice(0,8),row.origin,row.action,row.outcome,row.elapsed_ms+' ms']
                .map((cell,i) => <td key={i} className="p-2">{cell || '—'}</td>)}
            </tr>)}</tbody>
          </table>
          {!data.events.length && <p>No activity recorded.</p>}
        </div>
      </section>
    </>}
  </div>;
}
