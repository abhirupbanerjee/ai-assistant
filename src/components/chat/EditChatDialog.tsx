'use client';

import { useEffect, useState } from 'react';
import type { Thread, ThreadEditorData, UpdateThreadRequest } from '@/types';
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import Portal from '@/components/ui/Portal';

type Props = {
  threadId: string;
  onClose: () => void;
  onSaved: (chat: Pick<Thread, 'id' | 'title' | 'categories' | 'updatedAt'>) => void;
};

export default function EditChatDialog({ threadId, onClose, onSaved }: Props) {
  const [initial, setInitial] = useState<ThreadEditorData>();
  const [name, setName] = useState('');
  const [ids, setIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const endpoint = '/api/threads/' + encodeURIComponent(threadId);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const response = await fetch(endpoint + '?edit=1', { signal, cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data: ThreadEditorData = await response.json();
      if (signal.aborted) return;
      setInitial(data);
      setName(data.title);
      setIds(data.categories.map(c => c.id));
    }
    load().catch(() => {
      if (!signal.aborted) setError('Could not load this chat. Close the editor and try again.');
    });
    return () => controller.abort();
  }, [endpoint]);

  const selection = initial?.selection;
  const renamed = initial && name !== initial.title && name.trim() !== initial.title;
  const changed = initial && (ids.length !== initial.categories.length || initial.categories.some(c => !ids.includes(c.id)));
  const canSave = (renamed || changed) && (!renamed || (name.trim().length > 0 && name.trim().length <= 100))
    && (!changed || !selection?.single || ids.length === 1);
  const unavailable = initial?.categories.filter(c => !selection?.options.some(option => option.id === c.id)) ?? [];

  async function save() {
    if (!initial || !canSave || saving) return;
    const patch: UpdateThreadRequest = { version: initial.version };
    if (renamed) patch.title = name.trim();
    if (changed) patch.categoryIds = ids;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || 'Could not save this chat.');
        return;
      }
      onSaved({ id: threadId, title: data.title, categories: data.categories, updatedAt: new Date(data.updatedAt) });
    } catch {
      setError('Could not confirm the save. Reopen the editor to check the chat.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Portal>
      <div onTouchStart={event => event.stopPropagation()}>
        <Modal isOpen title="Edit chat" onClose={() => { if (!saving) onClose(); }}
          footer={<div className="flex justify-end gap-3">
            <Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" form="edit-chat" loading={saving} disabled={!canSave}>Save changes</Button>
          </div>}>
          {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
          {!initial && !error && <p role="status">Loading chat…</p>}
          {initial && <form id="edit-chat" className="space-y-4 text-sm text-slate-800"
            onSubmit={event => { event.preventDefault(); void save(); }}>
            <label className="block font-medium">Chat name
              <input autoFocus value={name} disabled={saving} maxLength={100} required
                onChange={event => setName(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base font-normal focus:ring-2 focus:ring-blue-500" />
            </label>
            {renamed && !name.trim() && <p className="text-red-700">Enter a chat name.</p>}
            <fieldset disabled={saving} className="min-w-0">
              <legend className="font-medium">Category</legend>
              {!selection ? <p className="mt-1">Switch to the chat’s organization to change its category.</p> : <>
                <div className="my-1.5 flex items-center justify-between gap-3 text-xs text-slate-600">
                  <span>{selection.single ? 'Choose one category.' : ids.length ? ids.length + ' selected' : 'Unassigned'}</span>
                  {!selection.single && ids.length > 0 && <button type="button" className="py-1 font-medium text-blue-700"
                    onClick={() => setIds([])}>Clear selection</button>}
                </div>
                <div className="max-h-52 divide-y overflow-y-auto overscroll-contain rounded-lg border border-slate-200">
                  {[...unavailable, ...selection.options].map(c => {
                    const checked = ids.includes(c.id);
                    const removed = unavailable.includes(c);
                    return <label key={c.id} className={`flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 ${checked ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50'}`}>
                      <input type={selection.single ? 'radio' : 'checkbox'} name="category" checked={checked}
                        disabled={removed && (!checked || selection.single)}
                        className="h-4 w-4 shrink-0 accent-blue-600"
                        onChange={() => setIds(selection.single ? [c.id] : checked ? ids.filter(id => id !== c.id) : [...ids, c.id])} />
                      <span className="min-w-0 break-words">{c.name}{removed && ' (unavailable)'}</span>
                    </label>;
                  })}
                  {!selection.options.length && <p className="p-3 text-slate-500">No available categories</p>}
                </div>
              </>}
            </fieldset>
            {changed && <p role="note" className="rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-950">
              {ids.length ? 'After your next prompt, recent messages from before the change may inform memory suggestions for review. Categorized chats may expire automatically.'
                : 'This chat will move to Chats. Existing memories will stay in their original categories.'}
            </p>}
          </form>}
        </Modal>
      </div>
    </Portal>
  );
}
