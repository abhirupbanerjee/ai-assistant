'use client';
import { useCallback, useEffect, useState } from 'react';
import type { DriveBindingAccount, DriveProvider } from '@/lib/db/drive-bindings-types';
import { guardedJson, OperationCoordinator, type SourceOperation } from '@/lib/connectors/source-selection-state';

interface Binding { id: string; revision: number; provider: DriveProvider; categoryId: number; accountId: string; resourceIds: string[]; live: boolean }
interface Setup { bindings: Binding[]; accounts: DriveBindingAccount[]; categories: { id: number; name: string }[] }
const labels = { google_drive: 'Google Drive', onedrive: 'OneDrive' };
export default function DriveKnowledgeSection() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [provider, setProvider] = useState<DriveProvider>('google_drive');
  const [bindingId, setBindingId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [resources, setResources] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [operations] = useState(() => new OperationCoordinator());
  const load = useCallback(async (operation: SourceOperation) => {
    const response = await fetch('/api/knowledge/drive-bindings', { cache: 'no-store', signal: operation.signal });
    operation.assertCurrent();
    if (!response.ok) {
      if ([401, 403, 422, 503].includes(response.status)) { setSetup(null); return; }
      throw new Error('Drive binding setup could not be loaded');
    }
    const data = await guardedJson<Setup>(operation, response);
    operation.assertCurrent();
    setSetup(data);
  }, []);
  useEffect(() => {
    operations.activate();
    const operation = operations.start('form');
    void load(operation).catch(error => { if (operation.isCurrent()) setStatus(error.message); })
      .finally(() => operations.finish('form', operation));
    return () => operations.dispose();
  }, [load, operations]);
  if (!setup) return status ? <p className="p-6 text-sm" role="status">{status}</p> : null;
  const accounts = setup.accounts.filter(account => account.provider === provider);
  const selected = setup.bindings.find(binding => binding.id === bindingId);
  const ids = resources.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const editForm = () => {
    // Also fence programmatic changes, not just the disabled fieldset's native controls.
    operations.cancel('form'); setBusy(false);
    setConfirmed(false); setStatus('');
  };
  const choose = (id: string) => {
    editForm(); setBindingId(id);
    const binding = setup.bindings.find(value => value.id === id);
    if (!binding) { setAccountId(''); setCategoryId(''); setResources(''); return; }
    setProvider(binding.provider); setAccountId(binding.accountId); setCategoryId(String(binding.categoryId)); setResources(binding.resourceIds.join('\n'));
  };
  return <section className="border-b p-6" aria-label="Drive knowledge sources">
    <h3 className="font-semibold">Google Drive and OneDrive — explicit read bindings</h3>
    <p className="my-2 text-sm text-gray-600">Use your Google or Microsoft account from Connected Accounts. No service accounts, app-only tokens, folders, descendants, search results, or linked files are implicitly authorized. Providers must be enabled for the category.</p>
    <fieldset disabled={busy} className="space-y-3">
      <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => {
        const operation = operations.start('form');
        setBusy(true); setConfirmed(false); setStatus('');
        void load(operation).catch(error => { if (operation.isCurrent()) setStatus(error.message); }).finally(() => {
          if (operation.isCurrent()) setBusy(false);
          operations.finish('form', operation);
        });
      }}>Refresh connected accounts and bindings</button>
      <label className="block text-sm">Binding <select className="ml-2 max-w-full rounded border p-1" value={bindingId} onChange={event => choose(event.target.value)}>
        <option value="">Create a new binding</option>
        {setup.bindings.map(binding => <option key={binding.id} value={binding.id}>{labels[binding.provider]} · category {binding.categoryId} · r{binding.revision}{binding.live ? '' : ' · stale: rebind required'}</option>)}
      </select></label>
      <label className="block text-sm">Provider <select className="ml-2 rounded border p-1" value={provider} onChange={event => {
        editForm(); setProvider(event.target.value as DriveProvider); setAccountId(''); setResources('');
      }}>
        <option value="google_drive">Google Drive</option><option value="onedrive">OneDrive</option>
      </select></label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm">Connected account <select className="block w-full rounded border p-2" value={accountId} onChange={event => { editForm(); setAccountId(event.target.value); }}>
          <option value="">Choose your connected account</option>
          {accountId && !accounts.some(account => account.id === accountId) && <option value={accountId}>Previous account unavailable — reconnect and reselect</option>}
          {accounts.map(account => <option key={account.id} value={account.id}>{account.label}</option>)}
        </select></label>
        <label className="text-sm">Owned/managed category <select className="block w-full rounded border p-2" value={categoryId} onChange={event => { editForm(); setCategoryId(event.target.value); }}>
          <option value="">Choose a category you manage</option>{setup.categories.map(category => <option key={category.id} value={category.id}>{category.name} (ID {category.id})</option>)}
        </select></label>
      </div>
      {!accounts.length && <p className="text-sm">No eligible {labels[provider]} account. Connect or reconnect the account in Connected Accounts, then refresh this list.</p>}
      <label className="block text-sm">Explicit resource IDs or supported URLs (one per line, 1–12)
        <textarea rows={4} className="block w-full rounded border p-2" value={resources} onChange={event => { editForm(); setResources(event.target.value); }} />
      </label>
      <p className="text-xs text-gray-600">Google: file/document ID or canonical Drive file / Google Docs URL without query parameters. OneDrive: driveId/itemId or the canonical Microsoft Graph drives/items URL. Sharing links and SharePoint paths are not accepted. The server normalizes and validates every resource.</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event => { editForm(); setConfirmed(event.target.checked); }} />I authorize this account to read exactly these resources in this category. This grants no writes and no access to descendants or linked resources. Saving a stale binding explicitly rebinds it to the current account credentials.</label>
      <button type="button" className="rounded bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
        disabled={!confirmed || !accounts.some(account => account.id === accountId) || !setup.categories.some(category => String(category.id) === categoryId) || ids.length < 1 || ids.length > 12}
        onClick={() => {
          if (operations.pending('form')) return;
          const operation = operations.start('form');
          setBusy(true); setStatus('');
          void (async () => {
            const response = await fetch('/api/knowledge/drive-bindings', { method: bindingId ? 'PUT' : 'POST', signal: operation.signal, headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ provider, accountId, categoryId: Number(categoryId), resourceIds: ids, confirmReadGrant: true,
                ...(bindingId ? { bindingId } : {}), expectedRevision: selected?.revision ?? 0 }) });
            const data = await guardedJson<{ code?: string; binding: Binding }>(operation, response);
            operation.assertCurrent();
            if (!response.ok) throw new Error(data.code || 'Drive binding save failed');
            await load(operation);
            operation.assertCurrent();
            setBindingId(data.binding.id); setResources(data.binding.resourceIds.join('\n')); setConfirmed(false);
            setStatus('Explicit read binding saved. Select it in a conversation with the matching category. Older binding revisions are invalidated.');
          })().catch(error => {
            if (operation.isCurrent()) { setConfirmed(false); setStatus(error.message); }
          }).finally(() => {
            if (operation.isCurrent()) setBusy(false);
            operations.finish('form', operation);
          });
        }}>Save {selected && !selected.live ? 'and rebind ' : ''}explicit read binding</button>
    </fieldset>
    {status && <p className="mt-3 break-words text-sm" role="status">{status}</p>}
  </section>;
}
