'use client';
import type { useThreadSources } from '@/hooks/useThreadSources';
import NotionDraftTaskPanel from './NotionDraftTaskPanel';

export default function SourcePolicyControls({ controls, disabled, categoryId }: {
  controls: ReturnType<typeof useThreadSources>; disabled: boolean; categoryId: number | null;
}) {
  const { availability, selection, change, busy, error, loadError, retry } = controls;
  if (loadError) return <div className="mx-3 mb-2 rounded border p-2 text-xs" role="status">
    <p>{loadError.replace(/\.$/,'')}. {selection.policy.mode === 'selected'
      ? 'Your Selected sources policy is preserved. Retry before sending; no Auto fallback is allowed.'
      : 'The saved source policy is unverified. You may send an ordinary request, but the server will reject it if this conversation requires Selected sources. No source policy will be changed.'}</p>
    <button type="button" className="mt-1 underline" disabled={disabled || busy} onClick={() => void retry()}>Retry source settings</button>
  </div>;
  if (!availability) return selection.policy.mode === 'selected' ? <div className="mx-3 mb-2 rounded border p-2 text-xs" role="status">
    Selected sources only is saved for this conversation, but source capabilities are unavailable. No Auto fallback is allowed.
    <button type="button" className="ml-2 underline" disabled={disabled || busy} onClick={() => void change({ version: 1, mode: 'auto', webEnabled: true }, {})}>Explicitly switch to Auto</button>
    {error && <p role="alert">{error}</p>}
  </div> : null;
  const selected = selection.policy.mode === 'selected';
  const bindings = availability.bindings.filter(b => b.categoryId === categoryId);
  const labels = { notion: 'Notion', google_drive: 'Google Drive', onedrive: 'OneDrive' };
  return <fieldset disabled={disabled || busy || !selection.ready} className="mx-3 mb-2 rounded-lg border p-2 text-xs" aria-label="Answer source policy">
    <div className="flex flex-wrap items-center gap-2">
      <label>Sources <select aria-label="Answer source mode" value={selected ? 'selected' : 'auto'} className="rounded border p-1"
        onChange={e => void change(e.target.value === 'auto' ? { version: 1, mode: 'auto', webEnabled: true } :
          { version: 1, mode: 'selected', sources: [], webEnabled: false }, selection.providerBindings)}>
        <option value="auto">Auto</option><option value="selected">Selected sources only</option>
      </select></label>
      {selected && availability.providers.map(provider => <label key={provider.id} title={provider.reason} className="flex items-center gap-1 rounded-full border px-2 py-1">
        <input type="checkbox" aria-label={`${labels[provider.id]} only-source selection`} disabled={(!provider.available || !bindings.some(b => b.provider === provider.id)) && !(selection.policy.mode === 'selected' && selection.policy.sources.includes(provider.id))}
          checked={selection.policy.mode === 'selected' && selection.policy.sources.includes(provider.id)}
          onChange={e => {
            const sources = selection.policy.mode === 'selected' ? selection.policy.sources : [];
            const candidates = bindings.filter(b => b.provider === provider.id);
            const candidate = candidates.length === 1 ? candidates[0] : undefined;
            void change({ version: 1, mode: 'selected', sources: e.target.checked ? [...sources, provider.id] : sources.filter(s => s !== provider.id), webEnabled: false },
              { ...selection.providerBindings, ...(candidate && !selection.providerBindings[provider.id] ? { [provider.id]: candidate.id } : {}) });
          }} />
        {labels[provider.id]}{!provider.available ? ' (unavailable)' : ''}
      </label>)}
      {selection.policy.mode === 'selected' && selection.policy.sources.map(provider => {
        const options = bindings.filter(b => b.provider === provider);
        const id = selection.providerBindings[provider] || '';
        return <label key={provider}>{labels[provider]} binding <select aria-label={`Approved ${labels[provider]} binding`} className="max-w-full rounded border p-1" value={id}
          onChange={e => {
            const next = { ...selection.providerBindings }; delete next[provider];
            if (e.target.value) next[provider] = e.target.value;
            void change(selection.policy, next);
          }}>
          <option value="">Choose an approved binding</option>
          {id && !options.some(b => b.id === id) && <option value={id}>Saved binding unavailable — reselect or remove source</option>}
          {options.map(b => <option key={b.id} value={b.id}>{labels[provider]} {b.root.slice(0, 16)} · revision {b.revision}</option>)}
        </select></label>;
      })}
      <a className="underline" href="/profile">Manage connected sources</a>
    </div>
    {selected && <p className="mt-1 text-gray-600">Web, history, memory and uploads are not evidence. At least one available source is required. Your Auto web preference is preserved.</p>}
    {selected && <p className="mt-1 text-gray-600">Choose a supported named model below; Auto model selection is not supported for Selected sources. This chat is read-only. Use the separately authorized Notion draft panel for writes.</p>}
    {selection.policy.mode === 'selected' && selection.policy.sources.includes('notion') && selection.bindingId && selection.threadId &&
      <NotionDraftTaskPanel key={`${selection.threadId}:${selection.bindingId}:${selection.revision}`} bindingId={selection.bindingId}
        threadId={selection.threadId} sourcePolicyRevision={selection.revision} />}
    {error && <p role="alert" className="mt-1 text-red-700">{error} <button type="button" className="underline" disabled={disabled || busy} onClick={() => void retry()}>Reload saved source settings</button></p>}
  </fieldset>;
}
