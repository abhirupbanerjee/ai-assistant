'use client';
import DesignLibrary from './DesignLibrary';
import PresentationBudget from './PresentationBudget';
import { useState, useEffect } from 'react';
import { formats, formatNames, type Policy, type Summary } from '@/lib/artifact-review/settings';

const endpoint = '/api/admin/settings/artifact-review';
type Data = {
  settings: Policy;
  models: { id: string; displayName: string }[];
  fallback?: string;
  inheritedReviewer?: string;
  recent: Summary[] | null;
};
export default function ArtifactReviewSettings() {
  return (
    <section className="max-w-5xl space-y-5">
      <h2 className="text-xl font-semibold">Artifacts</h2>
      <PresentationBudget />
      <DesignLibrary />
      <ReviewForm />
    </section>
  );
}

function ReviewForm() {
  const [data, setData] = useState<Data>();
  const [message, status] = useState('Loading review settings…');
  const [saving, busy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { cache: 'no-store', signal: controller.signal })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw Error(d.error);
        setData(d);
        status('');
      })
      .catch((e) => {
        if (!controller.signal.aborted) status(e.message);
      });
    return () => controller.abort();
  }, []);
  if (!data) return <p role="status">{message}</p>;
  const { settings: s, models, recent, fallback } = data;
  function change(p: Partial<Policy>) {
    setData((prev) => prev && { ...prev, settings: { ...prev.settings, ...p } });
    status('Unsaved changes');
  }
  async function save() {
    busy(true);
    try {
      const r = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(s),
      });
      const body = await r.json();
      if (!r.ok) throw Error(body.error);
      setData((prev) => prev && { ...prev, settings: body.settings });
      status('Review settings saved.');
    } catch (e) {
      status(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      busy(false);
    }
  }
  const fallbackName = models.find((m) => m.id === fallback)?.displayName || 'Automatic';
  return (
    <section className="admin-panel max-w-5xl space-y-5">
      <h3 className="font-semibold">Artifact Review</h3>
      <p>
        Review generated files before delivery. Automatic routing prefers a different eligible model.
        Unresolved content errors, incomplete checks and readability problems keep the file in draft.
      </p>
      <fieldset disabled={saving} className="space-y-4">
        {(
          [
            ['enabled', 'Enable AI review'],
            ['autoCorrect', 'Automatically correct and recheck files'],
            ['crossFile', 'Compare related files in the same request'],
            ['backupPinned', 'Allow a backup when a named reviewer is unavailable'],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2">
            <input type="checkbox" checked={s[key]} onChange={(e) => change({ [key]: e.target.checked })} />
            {label}
          </label>
        ))}
        <p className="text-sm">
          Reviewers receive generated content, the brief and, when comparison is enabled, facts and excerpts
          from related files. The image reviewer checks the rendered image. A permitted reviewer switch prefers the global fallback and reuses the same image. Regeneration can incur additional charges.
        </p>
        <div className="admin-fields grid gap-4 sm:grid-cols-2">
          {(
            [
              ['cycles', 'Maximum correction cycles', 2],
              ['imageRetries', 'Image regenerations per file', 1],
            ] as const
          ).map(([key, label, max]) => (
            <label key={key}>
              {label}
              <select
                className="ml-2 rounded border p-2"
                value={s[key]}
                onChange={(e) => change({ [key]: Number(e.target.value) })}
              >
                {Array.from({ length: max + 1 }, (_, i) => (
                  <option key={i}>{i}</option>
                ))}
              </select>
            </label>
          ))}
          <label className="grid gap-1">
            PowerPoint default author / editor
            <select
              className="w-full rounded border p-2"
              title="Explicit chat model choices take priority for writing and revising slides. This default still applies to Auto and editorial review."
              value={s.pptxAuthor}
              onChange={(e) => change({ pptxAuthor: e.target.value })}
            >
              <option value="">Use the request model</option>
              {s.pptxAuthor && !models.some((m) => m.id === s.pptxAuthor) && (
                <option value={s.pptxAuthor}>Unavailable · {s.pptxAuthor}</option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>{m.displayName || m.id}</option>
              ))}
            </select>
          </label>
          {formats.map((f) => {
            const id = s.reviewers[f] ?? (f === 'pptx' ? '__inherit' : '');
            return (
              <label key={f} className="grid gap-1">
                {f === 'pptx' ? 'PowerPoint reviewer' : f === 'image' ? 'Image reviewer' : formatNames[f]}
                <select
                  className="w-full rounded border p-2"
                  value={id}
                  onChange={(e) => {
                    const reviewers = { ...s.reviewers };
                    if (e.target.value === '__inherit') delete reviewers[f];
                    else reviewers[f] = e.target.value;
                    change({ reviewers });
                  }}
                >
                  {f === 'pptx' && <option value="__inherit">Use Presentation Generator settings{data.inheritedReviewer ? ' · ' + data.inheritedReviewer : ''}</option>}
                  <option value="">Global fallback · {fallbackName}</option>
                  {id && id !== '__inherit' && !models.some((m) => m.id === id) && (
                    <option value={id}>Unavailable · {id}</option>
                  )}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName || m.id}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
        <p className="text-sm">
          Cosmetic differences never block delivery or trigger another review. Chat reports corrected
          discrepancies and unresolved findings. Unresolved data issues always keep the file in draft.
        </p>
        <p className="text-sm">
          An explicit chat model writes new slides and revisions. Auto and unselected chats can use the
          PowerPoint default for dedicated deck requests. That default can also edit eligible corrections.
          The reviewer must be independent of both authors and editors.
          Selecting a reviewer here overrides the Presentation Generator’s reviewer and backup choice.
          Its review and correction switches still apply.
        </p>
        <button className="rounded bg-blue-700 px-4 py-2 text-white" onClick={save}>
          {saving ? 'Saving…' : 'Save settings'}
        </button>{' '}
        <span role="status">{message}</span>
      </fieldset>
      <h3 className="font-semibold">Recent reviews</h3>
      <p className="text-sm">
        The last 100 reviews in your organization. Cost shows an upper estimate for reported review tokens at
        catalog rates. It excludes file and image generation.
      </p>
      {!recent?.length ? (
        <p>{recent ? 'No recent reviews recorded.' : 'History unavailable.'}</p>
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                {[
                  'Time',
                  'Type',
                  'Author',
                  'Correction editor',
                  'Reviewer',
                  'Reviewer switch',
                  'Result',
                  'Image generation',
                  'Renderer',
                  'Verification failure',
                  'Coverage',
                  'Hints',
                  'Rejected attempts',
                  'Corrected findings',
                  'Outstanding',
                  'Edits',
                  'Related files',
                  'Calls',
                  'Tokens',
                  'Seconds',
                  'Cost ceiling',
                ].map((n) => (
                  <th className="p-2" key={n}>
                    {n}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {recent.map((r, i) => (
                <tr key={i} className="border-t">
                  {[
                    new Date(r.at).toLocaleString(),
                    formatNames[r.format],
                    r.requestedAuthor && r.author && r.requestedAuthor !== r.author
                      ? r.author + ' (default ' + r.requestedAuthor + ')' : r.author,
                    r.editor,
                    r.reviewer,
                    r.backup && [r.requestedReviewer, r.backup].filter(Boolean).join(' · '),
                    r.image?.generationStatus==='failed'?'Generation failed':r.disposition ?? (r.passed ? (r.minorCount ? 'Passed with notes (' + r.minorCount + ')' : 'Passed') : 'Draft'),
                    r.image && [r.image.provider,r.image.requestedModel,r.image.modelVersion,r.image.style,r.image.resolution,r.image.dimensions,
                      r.image.generationStatus, r.image.firstRule && 'First validation error '+r.image.firstRule,
                      r.image.textChecked && 'Editable text checked',
                      r.image.generationMs!=null && (r.image.generationMs/1000).toFixed(1)+'s generation',
                      r.image.retryTokens!=null && r.image.retryTokens+' retry tokens',
                      r.image.retryEstimateUsd!=null && '$'+r.image.retryEstimateUsd.toFixed(6)+' retry estimate (included)',
                      r.image.generationId && 'ID '+r.image.generationId,
                      r.image.attempts+' attempts', (r.image.tokens ?? 'Unknown')+' generation tokens',
                      r.image.svgAuthor && 'SVG author '+r.image.svgAuthor,
                      r.image.svgTokens!=null && r.image.svgTokens+' SVG author tokens',
                      r.image.svgEstimateUsd!=null && '$'+r.image.svgEstimateUsd.toFixed(6)+' SVG authoring estimate',
                      r.image.inputEstimateUsd==null?'Unknown input cost':'$'+r.image.inputEstimateUsd.toFixed(6)+' input estimate',r.image.additionalCost,
                      r.image.outputEstimateUsd == null ? 'Unknown output cost' : '$'+r.image.outputEstimateUsd.toFixed(4)+' output estimate'].filter(Boolean).join(' · '),
                    r.renderer ? 'Renderer queue ' + r.renderer.queueMs + ' ms · ' + r.renderer.submissions + ' submissions' : undefined,
                    r.renderer?.failure ?? r.verificationFailure,
                    r.pages ? (r.reviewedPages??0)+'/'+r.pages : undefined,
                    r.hints,
                    r.rejected,
                    r.correctedCount,
                    r.unresolvedCount,
                    r.edits,
                    r.peers,
                    r.calls,
                    r.tokens,
                    (r.durationMs / 1000).toFixed(1),
                    r.costCeiling == null ? '—' : '$' + r.costCeiling.toFixed(5),
                  ].map((v, j) => (
                    <td key={j} className="p-2">
                      {v ?? '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
