'use client';
import { useEffect, useState } from 'react';
import type { NotionDraftIntent, NotionDraftReceipt, NotionWriteGrant } from '@/types/notion-authoring';

export default function NotionDraftTaskPanel({ bindingId, threadId, sourcePolicyRevision, manageGrant = false }: {
  bindingId: string; threadId?: string; sourcePolicyRevision?: number; manageGrant?: boolean;
}) {
  const [settings, setSettings] = useState<{ binding: { revision: number; rootIds: string[] }; grant: NotionWriteGrant | null; capabilities: { taskWrites: boolean; authoritativeReads: boolean } } | null>(null);
  const [receipts, setReceipts] = useState<NotionDraftReceipt[]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const [root, setRoot] = useState('');
  const [taskText, setTaskText] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [anchor, setAnchor] = useState('');
  const [edit, setEdit] = useState<NotionDraftReceipt | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<NotionDraftIntent | null>(null);
  const [result, setResult] = useState<NotionDraftReceipt | null>(null);
  const load = async (signal?: AbortSignal) => {
    const res = await fetch(`/api/knowledge/notion/write-grant?bindingId=${encodeURIComponent(bindingId)}`, { cache: 'no-store', signal });
    const data = await res.json();
    if (!res.ok) throw new Error(data.code || 'Authoring settings unavailable');
    if (signal?.aborted) return;
    setSettings(data); setReceipts(data.receipts); setRoots(data.grant?.rootIds || []); setRoot(data.grant?.rootIds[0] || '');
  };
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
    // Mounted with a key for each binding/thread/policy revision by callers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingId]);
  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Draft request failed'); }
    finally { setBusy(false); }
  };
  const post = async (url: string, payload: unknown, method = 'POST') => {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.code || 'Draft request failed');
    return data;
  };
  const grant = settings?.grant;
  const canWrite = !!settings?.capabilities.taskWrites && !!settings.capabilities.authoritativeReads && grant?.enabled && grant.bindingRevision === settings.binding.revision;
  return <details className="mt-2 rounded border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Notion draft task — explicit bounded scope</summary>
    <p className="my-2">Source selection is not write permission. This action writes exactly the text below once. Drafts inherit the selected parent’s visibility; “draft” is an app convention, not private publication status. No approval, promotion, sharing or publishing workflow is included.</p>
    {manageGrant && settings && <fieldset disabled={busy} className="my-3 space-y-2 rounded border p-2">
      <legend>Separate binding opt-in: allow draft writes</legend>
      {settings.binding.rootIds.map(id => <label key={id} className="block break-all"><input type="checkbox" checked={roots.includes(id)} onChange={e => {
        setConfirmed(false); setRoots(e.target.checked ? [...roots, id] : roots.filter(x => x !== id));
      }} /> Allow child draft creation under page {id}</label>)}
      <label className="block"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I separately grant create and app-draft append access under these roots for this binding. Read selection alone does not authorize writes.</label>
      <button type="button" className="rounded border px-2 py-1" disabled={!confirmed || !roots.length || !settings.capabilities.taskWrites} onClick={() => void act(async () => {
        await post('/api/knowledge/notion/write-grant', { bindingId, bindingRevision: settings.binding.revision, expectedRevision: grant?.revision || 0,
          rootIds: roots, enabled: true, confirmDraftWriteGrant: true }, 'PUT'); setConfirmed(false); await load();
      })}>Allow draft writes for selected roots</button>
      {grant?.enabled && <button type="button" className="ml-2 rounded border px-2 py-1" onClick={() => void act(async () => {
        await post('/api/knowledge/notion/write-grant', { bindingId, bindingRevision: settings.binding.revision, expectedRevision: grant.revision,
          rootIds: [], enabled: false, confirmDraftWriteGrant: true }, 'PUT'); await load();
      })}>Revoke draft writes</button>}
    </fieldset>}
    {!canWrite ? <p>Draft writes are unavailable or not separately granted. Manage the binding in your profile.</p> : <fieldset disabled={busy || !!pending} className="space-y-2">
      <p>{edit ? `Append to verified app-created draft ${edit.resourceId}` : 'Create one child draft'}. Other existing pages cannot be edited in this slice.</p>
      <label className="block">Approved root<select className="ml-2 max-w-full rounded border p-1" value={root} onChange={e => setRoot(e.target.value)}>
        {grant.rootIds.map(id => <option key={id} value={id}>{id}</option>)}
      </select></label>
      <label className="block">Task description<input className="block w-full rounded border p-2" value={taskText} maxLength={1000} onChange={e => setTaskText(e.target.value)} placeholder="Describe this one create or append task" /></label>
      {!edit && <label className="block">Exact title<input className="block w-full rounded border p-2" value={title} maxLength={200} onChange={e => setTitle(e.target.value)} /></label>}
      {edit && <label className="block">Exact last line to append after<input className="block w-full rounded border p-2" value={anchor} maxLength={500} onChange={e => setAnchor(e.target.value)} /></label>}
      <label className="block">Exact {edit ? 'appended' : 'draft'} content<textarea className="block w-full rounded border p-2" rows={5} maxLength={8000} value={body} onChange={e => setBody(e.target.value)} /></label>
      <p>Plain paragraphs, headings and simple dash lists only. No links, mentions, embeds or rich blocks. Append requires the unchanged verified draft and one exact terminal line.</p>
      <button type="button" className="rounded bg-blue-600 px-3 py-2 text-white disabled:opacity-50" disabled={!root || taskText.trim().length < 8 || !body || (!edit && !title) || (!!edit && !anchor)} onClick={() => void act(async () => {
        const common = { version: 1 as const, operationId: crypto.randomUUID(), bindingId, bindingRevision: settings!.binding.revision, grantRevision: grant.revision,
          rootId: root, taskText, body, ...(threadId ? { threadId, sourcePolicyRevision } : {}) };
        const intent: NotionDraftIntent = edit ? { ...common, action: 'draft_append', pageId: edit.resourceId!, expectedBodyHash: edit.bodyHash!, anchor } : { ...common, action: 'draft_create', title };
        setPending(intent);
        const data = await post('/api/knowledge/notion/draft-tasks', intent); setResult(data.receipt); await load();
      })}>Authorize this one task and {edit ? 'append' : 'create draft'}</button>
    </fieldset>}
    {pending && !result && <button type="button" className="my-2 underline" disabled={busy} onClick={() => void act(async () => {
      const data = await post('/api/knowledge/notion/draft-tasks', pending); setResult(data.receipt); await load();
    })}>Check/replay the same operation safely (no new operation ID)</button>}
    {result && <p role="status" className="my-2">{result.saved ? 'Saved and materially verified' : 'NOT confirmed saved'} · {result.outcome} · {result.operationId}. {result.warnings.join('; ')} {result.location && <a href={result.location} target="_blank" rel="noreferrer" className="underline">Open in Notion</a>}</p>}
    {pending && <button type="button" disabled={busy} className="my-2 underline" onClick={() => {
      setPending(null); setResult(null); setEdit(null); setTitle(''); setBody(''); setTaskText(''); setAnchor('');
    }}>Start a separate intentional task (never a retry)</button>}
    <h4 className="mt-3 font-medium">Recent durable receipts</h4>
    <button type="button" disabled={busy} className="underline" onClick={() => void act(() => load())}>Refresh receipts</button>
    <ul>{receipts.map(r => <li key={r.operationId} className="my-2 break-words">
      {r.saved ? 'Saved / verified' : 'Not confirmed saved'} · {r.outcome} · {r.operationId} {r.warnings.join('; ')}
      {r.location && <> · <a href={r.location} target="_blank" rel="noreferrer" className="underline">Open page</a></>}
      {canWrite && r.saved && r.resourceId && r.bodyHash && !pending && <button type="button" className="ml-2 underline" onClick={() => { setEdit(r); setBody(''); setTaskText(''); setAnchor(''); }}>Scope a new append task</button>}
    </li>)}</ul>
    {error && <p role="alert" className="my-2 text-red-700">{error}. No new operation should be submitted to recover an uncertain write.</p>}
  </details>;
}
