import { smokeStatus, type LifecycleState } from './lifecycle-policy';
import type { SiteEvent } from '../db/compat/site-projects';

export const expected = {
  document: 'HTTP 200 HTML, pinned revision and visible main content',
  navigation: 'A second page opens from an internal link',
  session: 'Preview session is authenticated',
  collections: 'Configured collections return valid records',
  resources: 'No request failures, blocked navigation or page errors',
};
type Step = {
  key: keyof typeof expected;
  status: 'passed' | 'failed' | 'skipped' | 'not reached';
  ms?: number;
};
export type RunEvidence = {
  pending?: boolean;
  run?: string;
  started: string;
  duration: number;
  steps: Step[];
  reason?: string;
};
export type RecordedCheck = {
  name: string;
  status: string;
  provider?: string;
  link?: string;
  history?: { at: string; status: string; evidence?: RunEvidence }[];
};

// Keep the worker protocol bounded. Never persist arbitrary strings from a page or diagnostics.
export function smokeEvidence(result: { run?: unknown; steps?: unknown }, start: number): RunEvidence {
  const raw = result.steps as Record<string, { status: string; ms: number }> | undefined;
  const steps: Step[] = [];
  if (raw)
    for (const key of Object.keys(expected) as Step['key'][]) {
      const row = raw[key];
      const status = row?.status;
      if (status === 'passed' || status === 'failed' || status === 'skipped')
        steps.push({
          key,
          status,
          ms: Number.isInteger(row.ms) && row.ms > 0 && row.ms <= 45000 ? row.ms : undefined,
        });
      else steps.push({ key, status: 'not reached' });
    }
  const run = typeof result.run === 'string' && /^[0-9a-f-]{36}$/.test(result.run) ? result.run : undefined;
  return { run, started: new Date(start).toISOString(), duration: Math.max(0, Date.now() - start), steps };
}
export function previewCheck(site: LifecycleState, head: string): RecordedCheck {
  const events: SiteEvent[] = JSON.parse(site.history_json);
  const finished = new Set(
    events
      .filter((e) => e.revision === head && e.note === site.id && e.evidence && !e.evidence.pending)
      .map((e) => e.evidence?.run),
  );
  const history = events
    .filter(
      (e) =>
        e.revision === head &&
        e.note === site.id &&
        (!e.evidence?.pending || !finished.has(e.evidence.run)) &&
        (['smoke_passed', 'smoke_failed'].includes(e.action) || (e.action === 'smoke_not_run' && e.evidence)),
    )
    .reverse()
    .slice(0, 10)
    .map((e) => ({
      at: e.at,
      status: e.evidence?.pending
        ? Date.now() - Date.parse(e.at) > 60000
          ? 'interrupted'
          : 'in_progress'
        : e.action.slice(6),
      evidence: e.evidence,
    }));
  return {
    name: 'Website preview smoke test',
    provider: 'Sites browser worker',
    status: site.draft_revision === head ? smokeStatus(site) : 'not_run',
    history,
  };
}
export function checkSummary({
  items,
  partial,
  unavailable,
}: {
  items: RecordedCheck[];
  partial?: boolean;
  unavailable?: boolean;
}) {
  if (unavailable) return 'Check history unavailable. Verify provider permissions.';
  const recorded = items.filter((x) => x.status !== 'not_run');
  if (!recorded.length)
    return 'No current results for this revision.' + (partial ? ' Provider history is partial.' : '');
  const passed = recorded.filter((x) => ['passed', 'success'].includes(x.status)).length;
  return (
    passed +
    ' of ' +
    recorded.length +
    ' recorded ' +
    (recorded.length === 1 ? 'check' : 'checks') +
    ' passed' +
    (partial ? ' (partial history).' : '.')
  );
}
