'use client';
import { useEffect, useState } from 'react';
import type { KnowledgeBindingContract } from '@/types/hosted-connectors';
import NotionDraftTaskPanel from '@/components/chat/NotionDraftTaskPanel';
import DriveKnowledgeSection from './DriveKnowledgeSection';

interface Connection { id: string; status: string; remote_workspace_id: string | null }
interface Binding { id: string; revision: number; contract: KnowledgeBindingContract }
export default function HostedKnowledgeSection() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [categories, setCategories] = useState<{ id: number; name: string }[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [connectionId, setConnectionId] = useState('');
  const [bindingId, setBindingId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [root, setRoot] = useState('');
  const [resources, setResources] = useState('');
  const [instructions, setInstructions] = useState('');
  const [templates, setTemplates] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [candidates, setCandidates] = useState<string[]>([]);
  const load = async () => {
    const res = await fetch('/api/connectors/notion-mcp/status', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json(); setEnabled(data.capabilities.hosted); setConnections(data.connections);
    const b = await fetch('/api/knowledge/bindings', { cache: 'no-store' });
    if (b.ok) { const data = await b.json(); setBindings(data.bindings); setCategories(data.categories); }
  };
  useEffect(() => { void load().catch(() => undefined); }, []);
  const post = async (url: string, body: unknown, method = 'POST') => {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.code || 'Connector request failed');
    return data;
  };
  const act = async (action: () => Promise<void>) => {
    setBusy(true); setStatus('');
    try { await action(); } catch (e) { setStatus(e instanceof Error ? e.message : 'Connector request failed'); }
    finally { setBusy(false); }
  };
  const chooseBinding = (id: string) => {
    setBindingId(id); setConfirmed(false); setCandidates([]);
    const b = bindings.find(b => b.id === id);
    if (!b) { setRoot(''); setResources(''); setInstructions(''); setTemplates(''); return; }
    setConnectionId(b.contract.scope.connectionId); setCategoryId(String(b.contract.scope.categoryId));
    setRoot(b.contract.navigationRoot); setResources(b.contract.readResources.join('\n'));
    setInstructions(b.contract.instructionRoots.join('\n')); setTemplates(b.contract.templateRoots.join('\n')); setTimezone(b.contract.timezone);
  };
  if (!enabled) return <DriveKnowledgeSection />;
  return <><section className="border-b p-6" aria-label="Hosted Notion knowledge sources">
    <h3 className="font-semibold">Hosted Notion MCP — knowledge sources and scoped drafts</h3>
    <p className="my-2 text-sm text-gray-600">Separate from legacy Notion REST and global MCP. Connecting does not grant KB access. Only explicitly approved page IDs can be read. Draft writes require a separate opt-in and a bounded user-authorized task below.</p>
    <fieldset disabled={busy} className="space-y-3">
      <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => void act(async () => {
        const data = await post('/api/connectors/notion-mcp/start', {}); window.location.assign(data.authorizationUrl);
      })}>Connect a new hosted Notion account</button>
      {connections.map(c => <div key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
        <span>Connection {c.id.slice(0, 8)} · {c.status} · workspace {c.remote_workspace_id || 'identity unresolved (no read rights)'}</span>
        <button type="button" className="underline" onClick={() => void act(async () => {
          const data = await post('/api/connectors/notion-mcp/start', { connectionId: c.id }); window.location.assign(data.authorizationUrl);
        })}>Reconnect</button>
        <button type="button" className="underline" onClick={() => void act(async () => {
          await post('/api/connectors/notion-mcp/disconnect', { connectionId: c.id }); await load(); setStatus('Disconnected locally. Remote revocation is unconfirmed. Existing bindings are fenced.');
        })}>Disconnect</button>
      </div>)}
      <label className="block text-sm">Binding <select className="ml-2 max-w-full rounded border p-1" value={bindingId} onChange={e => chooseBinding(e.target.value)}>
        <option value="">Create a new binding</option>{bindings.map(b => <option key={b.id} value={b.id}>{b.contract.navigationRoot.slice(0, 8)} · category {b.contract.scope.categoryId} · r{b.revision}</option>)}
      </select></label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm">Hosted account<select className="block w-full rounded border p-2" value={connectionId} onChange={e => { setConnectionId(e.target.value); setConfirmed(false); }}>
          <option value="">Choose a connected account</option>{connections.filter(c => c.status === 'connected').map(c => <option key={c.id} value={c.id}>{c.id.slice(0, 8)} · {c.remote_workspace_id}</option>)}
        </select></label>
        <label className="text-sm">Owned/managed category<select className="block w-full rounded border p-2" value={categoryId} onChange={e => { setCategoryId(e.target.value); setConfirmed(false); }}>
          <option value="">Choose a category you manage</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name} (ID {c.id})</option>)}
        </select></label>
      </div>
      <label className="block text-sm">Navigation root URL or page ID<input className="block w-full rounded border p-2" value={root} onChange={e => { setRoot(e.target.value); setConfirmed(false); setCandidates([]); }} /></label>
      <button type="button" className="rounded border px-3 py-2 text-sm" disabled={!root || !connectionId || !categoryId} onClick={() => void act(async () => {
        const data = await post('/api/knowledge/discover', { connectionId, categoryId: Number(categoryId), navigationRoot: root, confirmRootRead: true });
        setCandidates(data.candidates.map((c: { resourceId: string }) => c.resourceId));
        setStatus(`Root read proof: ${data.coverage}. Hash ${data.contentHash}. No linked pages were read or granted.`);
      })}>Authorize one root read and discover navigation links</button>
      {candidates.length > 0 && <div className="text-sm">Discovered IDs (ungranted): {candidates.map(id => <span className="mr-2 break-all" key={id}>{id}</span>)}</div>}
      <label className="block text-sm">Explicitly approved read page IDs/URLs (one per line, maximum 12; include the root)<textarea className="block w-full rounded border p-2" rows={3} value={resources} onChange={e => { setResources(e.target.value); setConfirmed(false); }} /></label>
      <label className="block text-sm">Instruction page IDs (must also be explicitly approved above)<textarea className="block w-full rounded border p-2" value={instructions} onChange={e => { setInstructions(e.target.value); setConfirmed(false); }} /></label>
      <label className="block text-sm">Template page IDs (outside pages require explicit inclusion above)<textarea className="block w-full rounded border p-2" value={templates} onChange={e => { setTemplates(e.target.value); setConfirmed(false); }} /></label>
      <label className="block text-sm">Timezone<input className="ml-2 rounded border p-1" value={timezone} onChange={e => setTimezone(e.target.value)} /></label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I explicitly grant this hosted account read access to exactly these pages for this category. Links, descendants, templates and search results do not automatically expand this grant. No write or relation grant is included.</label>
      <button type="button" className="rounded bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50" disabled={!confirmed || !root || !resources || !connectionId || !categoryId} onClick={() => void act(async () => {
        const split = (v: string) => v.split(/[\n,]/).map(x => x.trim()).filter(Boolean);
        const saved = await post('/api/knowledge/bindings', { bindingId: bindingId || undefined, expectedRevision: bindings.find(b => b.id === bindingId)?.revision || 0,
          connectionId, categoryId: Number(categoryId), navigationRoot: root, readResources: split(resources), instructionRoots: split(instructions), templateRoots: split(templates), timezone, confirmReadGrant: true }, bindingId ? 'PUT' : 'POST');
        await load(); setBindingId(saved.id); setConfirmed(false); setStatus('Read binding saved. Old run revisions are invalidated. Select this binding in a matching-category conversation.');
      })}>Save explicit read binding</button>
    </fieldset>
    {bindingId && <NotionDraftTaskPanel key={bindingId} bindingId={bindingId} manageGrant />}
    {status && <p className="mt-3 break-words text-sm" role="status">{status}</p>}
  </section><DriveKnowledgeSection /></>;
}
