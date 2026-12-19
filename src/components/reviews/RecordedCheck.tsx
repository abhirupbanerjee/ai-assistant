import { expected, type RecordedCheck } from '@/lib/site-hosting/checks';

export function CheckDetails({ check }: { check: RecordedCheck }) {
  const pass = ['success', 'passed'].includes(check.status);
  return (
    <details className="border-t pt-2 text-sm">
      <summary className="cursor-pointer break-words">
        {check.name} · {check.provider ?? 'GitHub'}
        <span
          className={
            'ml-2 rounded px-2 py-1 text-xs font-medium ' +
            (pass ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-800')
          }
        >
          {check.status.replaceAll('_', ' ')}
        </span>
      </summary>
      {check.link?.startsWith('https://github.com/') && (
        <a className="underline" href={check.link} rel="noreferrer" target="_blank">
          View provider output
        </a>
      )}
      {!check.history?.length && !check.link && (
        <p className="py-2">No step outputs recorded for this revision.</p>
      )}
      {check.history?.map(({ at, status, evidence }, i) => (
        <section key={at + i} className="my-3 border-l-2 pl-3">
          <p>
            {i ? 'Previous attempt' : 'Latest recorded attempt'} · {at} · {status.replaceAll('_', ' ')}{' '}
            {evidence && ' · ' + evidence.duration + ' ms'}
          </p>
          {evidence?.reason && <p>{evidence.reason}</p>}
          {!evidence?.steps.length ? (
            <p>Step outputs were not saved for this run.</p>
          ) : (
            <>
              <ul className="my-2 space-y-1">
                {evidence.steps.map((s) => (
                  <li key={s.key}>
                    <strong>{s.status === 'skipped' ? 'Not applicable' : s.status}</strong> ·{' '}
                    {expected[s.key]} {s.ms && '(' + s.ms + ' ms)'}
                  </li>
                ))}
              </ul>
              <a
                className="underline"
                download="preview-check.json"
                href={
                  'data:application/json;charset=utf-8,' +
                  encodeURIComponent(JSON.stringify({ at, status, ...evidence }, null, 2))
                }
              >
                Download test results
              </a>
            </>
          )}
        </section>
      ))}
      {check.provider && (
        <p className="text-xs">
          Checks preview availability and authentication. KPI calculations and interactive sign-in require
          separate tests. Rerunning in Sites clears approval.
        </p>
      )}
    </details>
  );
}
