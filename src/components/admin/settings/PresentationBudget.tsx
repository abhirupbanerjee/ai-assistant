'use client';

import { useEffect, useState } from 'react';
import { MAX_SLIDES, MIN_SLIDE_LIMIT, presentationBudget, validSlideLimit } from '@/lib/pptxgen/budget';

const endpoint = '/api/admin/tools/pptx_gen';

export default function PresentationBudget() {
  const [saved, setSaved] = useState<number>();
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('Loading slide limit…');
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const value = presentationBudget((await response.json()).config?.maxSlides);
        setSaved(value);
        setDraft(String(value));
        setMessage('');
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage('Could not load the slide limit. Reload to try again.');
      });
    return () => controller.abort();
  }, []);

  const limit = Number(draft);
  const invalid = saved !== undefined && !validSlideLimit(limit);
  async function save() {
    if (saving || saved === undefined || invalid || saved === limit) return;
    setSaving(true);
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { maxSlides: limit } }),
      });
      if (!response.ok || (await response.json()).tool?.config?.maxSlides !== limit) throw Error();
      setSaved(limit);
      setMessage('Slide limit saved.');
    } catch {
      setMessage('Slide limit could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset className="space-y-3 rounded-lg border p-4" disabled={saving || saved === undefined}>
      <legend className="px-1 font-semibold">PowerPoint generation</legend>
      <label className="flex flex-wrap items-center gap-3">
        Maximum slides per presentation
        <input type="number" min={MIN_SLIDE_LIMIT} max={MAX_SLIDES} step={1} required
          className="w-24 rounded border p-2" aria-describedby="slide-limit-help slide-limit-status"
          aria-invalid={invalid} value={draft}
          onChange={e => { setDraft(e.target.value); setMessage(''); }} />
      </label>
      <p id="slide-limit-help" className="text-sm">
        Choose {MIN_SLIDE_LIMIT} to {MAX_SLIDES} slides, including the cover, closing and any split pages.
        Shorter requests keep their own limit. This also updates the Presentation Generator tool.
      </p>
      <button type="button" className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50"
        disabled={invalid || saved === limit} onClick={save}>{saving ? 'Saving…' : 'Save slide limit'}</button>{' '}
      <span role="status" id="slide-limit-status">
        {invalid ? `Enter a whole number from ${MIN_SLIDE_LIMIT} to ${MAX_SLIDES}.` : message}
      </span>
    </fieldset>
  );
}
