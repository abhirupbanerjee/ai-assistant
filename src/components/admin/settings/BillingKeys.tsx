'use client';

import { useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import { billingProviders, type BillingKeySettings, type BillingKeyStatus, type BillingProvider } from '@/lib/billing-providers';

const endpoint = '/api/admin/billing-keys';
const fallbackLabel = { environment: 'Server environment', platform: 'Uses platform key', none: 'Not configured' };

export default function BillingKeys() {
  const [settings, setSettings] = useState<BillingKeySettings>();
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState<BillingProvider>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<BillingProvider>();
  const [notice, setNotice] = useState<{ id: BillingProvider; text: string; error?: boolean }>();

  useEffect(() => {
    const abort = new AbortController();
    fetch(endpoint, { cache: 'no-store', signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.providers)) throw new Error();
      setSettings(data);
    }).catch(() => { if (!abort.signal.aborted) setLoadError(true); });
    return () => abort.abort();
  }, []);

  function edit(id?: BillingProvider) {
    setEditing(id);
    setDraft('');
    setNotice(undefined);
  }

  async function update(row: BillingKeyStatus, action: 'save' | 'remove' | 'test') {
    const { id, revision, fallback } = row;
    if (busy) return;
    if (action === 'remove') {
      const consequence = fallback === 'environment' ? 'Reports will use the server environment key.'
        : fallback === 'platform' ? 'Reports will use the platform key.' : 'Account reporting will stop.';
      if (!window.confirm(`Remove the saved ${billingProviders[id].name} billing key? ${consequence} This does not revoke the provider key.`)) return;
    }
    setBusy(id);
    setNotice(undefined);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action, ...(action === 'test' ? {} : { revision }),
          ...(editing === id && action !== 'remove' ? { key: draft.trim() } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) {
        setNotice({ id, text: data.error || 'Request failed.', error: true });
        return;
      }
      if (action !== 'test') {
        setSettings(data);
        edit();
      }
      setNotice({ id, text: action === 'test' ? 'Reporting access verified.' :
        action === 'remove' ? 'Saved key removed.' : 'Reporting access verified and key saved.' });
    } catch {
      setNotice({ id, text: 'Could not confirm the result. Reload to check the current setting.', error: true });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section id="billing-keys" className="rounded-xl border bg-white px-4 pt-4 [overflow-wrap:anywhere]">
      <h3 className="font-semibold text-gray-900">Admin API keys</h3>
      <p className="mb-3 mt-1 text-sm text-gray-600">
        These keys are used only for provider reports. Each key is verified and saved separately.
        Encrypted keys saved here take priority over the server environment.
      </p>
      {loadError && <p role="alert" className="pb-4 text-sm text-red-700">Could not load billing settings. Reload to retry.</p>}
      {!settings && !loadError && <p className="pb-4 text-sm">Checking billing settings…</p>}
      {settings && !settings.encryptionReady && <p role="alert" className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">
        Configure DATA_SOURCE_ENCRYPTION_KEY on the server to save admin keys. Preserve the original encryption key if credentials already exist.
      </p>}
      {settings?.providers.map(row => {
        const { id, saved, fallback } = row;
        const info = billingProviders[id];
        const open = editing === id;
        const disabled = !!busy || (!!editing && !open);
        return (
          <div key={id} className="border-t py-4" role="group" aria-label={info.name + ' billing'}>
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-semibold text-gray-900">{info.name}</h4>
                  <span className="rounded bg-gray-100 px-2 py-1 text-xs text-gray-700">
                    {saved ? 'Saved in app' : fallbackLabel[fallback]}
                  </span>
                </div>
                <p className="mt-1 text-sm text-gray-600">{info.hint}</p>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500">
                  <code>{info.env}</code>
                  <a className="text-blue-700 underline" href={info.url} target="_blank" rel="noopener noreferrer">Open {info.name} console</a>
                </div>
              </div>
              {!open && <div className="flex shrink-0 flex-wrap gap-2">
                {(saved || fallback !== 'none') && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => update(row, 'test')}>Test</Button>}
                <Button size="sm" disabled={disabled || !settings.encryptionReady} onClick={() => edit(id)}>
                  {saved ? 'Replace' : 'Add key'}
                </Button>
                {saved && <Button size="sm" variant="ghost" className="text-red-700" disabled={disabled} onClick={() => update(row, 'remove')}>Remove</Button>}
              </div>}
            </div>
            {open && <div className="mt-3 flex flex-col gap-2 lg:flex-row lg:items-center">
              <input type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false}
                aria-label={info.name + ' billing key'} placeholder={'Enter ' + info.name + ' billing key'}
                value={draft} disabled={!!busy} maxLength={2048} onChange={event => { setDraft(event.target.value); setNotice(undefined); }}
                className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-base" />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={disabled || !draft.trim()} onClick={() => update(row, 'save')}>Verify and save</Button>
                <Button size="sm" variant="secondary" disabled={disabled || !draft.trim()} onClick={() => update(row, 'test')}>Test only</Button>
                <Button size="sm" variant="ghost" disabled={disabled} onClick={() => edit()}>Cancel</Button>
              </div>
            </div>}
            {busy === id && <p role="status" className="mt-2 text-sm">Checking billing access…</p>}
            {notice?.id === id && <p role="status" className={`mt-2 text-sm ${notice.error ? 'text-red-700' : 'text-green-700'}`}>{notice.text}</p>}
          </div>
        );
      })}
    </section>
  );
}
