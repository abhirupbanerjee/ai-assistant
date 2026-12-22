'use client';
import { interactivePreview, previewSandbox } from '@/lib/site-hosting/interactive-preview';
import Link from 'next/link';
import { useCallback, useEffect, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { Solution } from '@/lib/projects/model';
import type { collect } from '@/lib/projects/context';
type Project = { id: string; name: string; version: number; thread?: string; instructions: string };
type Chat = { id: string; title: string };
type Check = { test: string; expected: string; actual: string; pass: boolean };
import Handover from './Handover';
import Definitions from './Definitions';
export type Info = {
  handover?:boolean;github?:boolean;drive?:boolean;onedrive?:boolean;
  integration?: Awaited<ReturnType<typeof import('@/lib/projects/definitions').impactReport>> & {
    defaults?: {model:string;effort:string};
    models:string[];
    schedules: Awaited<ReturnType<typeof import('@/lib/projects/monitor').schedules>>;
  };
  p: Project;
  chats: Chat[];
  available: Chat[];
  dev: boolean;
  prototypes: boolean;
  draftBlock?: string;
  files: {
    id: string;
    name: string;
    revision: number;
    stale: boolean;
    origin: string;
    digest: string;
    derived: boolean;
    checks?:import('@/lib/projects/file-review').FileReview[];
    indexing?: string;
    pinned: boolean;
  }[];
  candidates: {
    id: number;
    filename: string;
    kind: string;
    indexing?: string;
    manifest?: { files: unknown[]; chats: unknown[]; version: number };
  }[];
  reviews: { id: string; title: string; linked: boolean; version: number }[];
  sites: {
    id: string;
    name: string;
    linked: boolean;
    subdomain: string;
    version: number;
    head: string | null;
    draft_revision: string | null;
    revision: number | null;
    required: boolean | null;
    private_preview: boolean;
    stage: string;
    refresh_deck: boolean;
    report?: {
      presentation?: import('@/types/pptx-gen').PresentationReview;
      passed: boolean;
      screens: { width: number; file: string }[];
      answers: { question: string; actual: string; pass: boolean }[];
    };
  }[];
  design?: { stale: boolean; model: Solution; source: string; revision: number; approved: string };
  impact?: { metrics: string[]; views: string[] };
  report?: { passed: boolean; checks: Check[] };
  activity: { revision: number; action: string; created: string }[];
};
const card = 'rounded-xl border border-slate-200 bg-white p-5 space-y-3 min-w-0';
const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base';
const btn =
  'inline-flex min-h-10 items-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50';
const primary =
  'inline-flex min-h-10 items-center rounded-lg bg-blue-700 px-4 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50';
const row = 'flex flex-wrap items-center gap-2';
const title = 'text-lg font-semibold';
const link = 'text-blue-700 hover:underline';
function DraftUpdate({ site, design, send }: {
  site: Info['sites'][number];
  design: NonNullable<Info['design']>;
  send: (action: string, fields: Record<string, unknown>) => Promise<void>;
}) {
  if (!site.linked || !site.draft_revision) return null;
  const managed = !!site.required;
  if (managed && site.head !== site.draft_revision)
    return <span>Edited in Sites. Keep those changes or create a separate dashboard.</span>;
  if (!managed && !site.private_preview)
    return <span>Only unpublished private previews can be converted.</span>;
  if (managed && !['preview', 'deploy', 'maintain'].includes(site.stage)) return null;
  return (
    <details className="basis-full rounded-lg bg-slate-50 px-3 py-2">
      <summary className="cursor-pointer font-medium text-blue-800">
        {managed ? 'Refresh dashboard code' : 'Rebuild private Site from design'}
      </summary>
      <div className="mt-3 space-y-2">
        <p>
          Create a new private revision of <strong>{site.name}</strong> from {design.model.name} ·
          Design {design.revision} using the latest dashboard code.
        </p>
        {!managed && (
          <p>
            This replaces the entire draft, including its layout and custom code. The previous revision
            stays in Site history. Future approved designs can refresh this draft until it is edited in Sites.
            Sites with login or stored data need a separate dashboard.
          </p>
        )}
        <p>Publishing stays separate. The new draft requires browser tests and fresh approval.</p>
        <button type="button" className={primary} onClick={() => send('refreshSite', {
          site: site.id, draft: site.draft_revision, siteVersion: site.version,
          mode: managed ? 'refresh' : 'adopt',
        })}>
          {managed ? 'Refresh private draft' : 'Replace draft with dashboard'}
        </button>
      </div>
    </details>
  );
}
async function api(query: string, data?: Record<string, unknown>) {
  const response = await fetch('/api/projects' + query, {
    cache: 'no-store',
    ...(data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Project unavailable');
  return result;
}
export default function Projects() {
  const router = useRouter();
  const [list, setList] = useState<Project[]>([]),
    [info, set] = useState<Info>(),
    [busy, lock] = useState(true),
    [error, warn] = useState('');
  const [thread, from] = useState(''),
    [query, ask] = useState(''),
    [chat, choose] = useState(''),
    [evidence, show] = useState<Awaited<ReturnType<typeof collect>>>();
  const [demo,setDemo] = useState<{id:string;head:string;url:string}>();
  const [html, preview] = useState(''),
    [width, resize] = useState(1280);
  const frame = useRef<HTMLDivElement>(null);
  const epoch = useRef(0);
  const load = useCallback(async (id?: string) => {
    const n = ++epoch.current;
    const params = new URLSearchParams(window.location.search);
    const origin = params.get('thread') || '';
    from(origin);
    const index = await api('?thread=' + encodeURIComponent(origin));
    const project = id || params.get('id') || index.projects.find((x: Project) => x.thread)?.id;
    const next: Info | undefined = project ? await api('?id=' + project) : undefined;
    if (n !== epoch.current) return;
    setList(index.projects);
    set(next);
    show(undefined);
    preview('');
    setDemo(undefined);
    choose(next?.chats[0]?.id || '');
  }, []);
  const run = useCallback(async (job: () => Promise<void>) => {
    lock(true);
    warn('');
    try {
      await job();
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Project unavailable');
    } finally {
      lock(false);
    }
  }, []);
  useEffect(() => {
    void run(() => load());
    return () => {
      epoch.current++;
    };
  }, [load, run]);
  const p = info?.p,
    d = info?.design;
  const send = (action: string, fields: Record<string, unknown> = {}) =>
    run(async () => {
      if(action==='proposeDefinitions' && fields.file){
        const preview=await api('',{action:'inspectCatalogue',id:p?.id,version:p?.version,file:fields.file});
        const message=preview.report.map((s:import('@/lib/projects/catalogue').SheetReport)=>
          [s.sheet,s.mapping,s.count+' rows',s.duplicates+' duplicates'].join(' · ')).join('\n');
        if(!window.confirm(message+'\n\nStage only the recognised rows for review?'))return;
        fields.reviewedDigest=preview.digest;
      }
      const result = await api('', {
        action,
        id: p?.id,
        version: p?.version,
        revision: d?.revision,
        ...fields,
      });
      if (action === 'newChat') return router.push('/chat?thread=' + encodeURIComponent(result.thread));
      if (action === 'check') {
        show(result);
        return;
      }
      const id = action === 'create' ? result.id : p?.id;
      window.history.replaceState(null, '', '/projects?id=' + id);
      await load(id);
    });
  const download = (id: string) => '/api/projects?id=' + p?.id + '&file=' + id;
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-7 text-sm text-slate-800 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-5">
        <header>
          <h1 className="text-2xl font-bold">Private projects</h1>
          <p className="mt-2 text-slate-600">
            Link related chats once. Standard Chat can then use their recent decisions, summaries, uploads and
            generated files. Only you can open this project.
          </p>
        </header>
        {error && (
          <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-900">
            {error}{' '}
            <button className={link} onClick={() => run(() => load(p?.id))}>
              Reload
            </button>
          </p>
        )}
        {busy && <p role="status">Working…</p>}
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          <div className={card}>
            <div className={row}>
              {list.map((x) => (
                <button
                  key={x.id}
                  className={p?.id === x.id ? primary : btn}
                  onClick={() =>
                    run(async () => {
                      window.history.replaceState(
                        null,
                        '',
                        '/projects?id=' + x.id + (thread ? '&thread=' + encodeURIComponent(thread) : ''),
                      );
                      await load(x.id);
                    })
                  }
                >
                  {x.name}
                </button>
              ))}
            </div>
            <form
              className={row}
              onSubmit={(e) => {
                e.preventDefault();
                void send('create', {
                  name: new FormData(e.currentTarget).get('name'),
                  thread: thread && !list.some((x) => x.thread) ? thread : undefined,
                });
                e.currentTarget.reset();
              }}
            >
              <input
                name="name"
                aria-label="Project name"
                placeholder="New project name"
                required
                maxLength={100}
                className={field + ' max-w-xs'}
              />
              <button className={primary}>
                {thread && !list.some((x) => x.thread) ? 'Create with current chat' : 'Create project'}
              </button>
              {thread && p && !list.some((x) => x.thread) && (
                <button type="button" className={btn} onClick={() => send('link', { thread })}>
                  Add current chat to {p.name}
                </button>
              )}
            </form>
          </div>
          {info && p && (
            <div key={p.id + '-' + p.version} className="space-y-5">
              <div className="grid gap-5 lg:grid-cols-2">
                <section className={card}>
                  <h2 className={title}>{p.name}</h2>
                  <form
                    className="space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void send('instructions', { text: new FormData(e.currentTarget).get('text') });
                    }}
                  >
                    <textarea
                      className={field}
                      rows={3}
                      name="text"
                      aria-label="Project guidance"
                      maxLength={2000}
                      placeholder="Optional goals, terminology and standing preferences"
                      defaultValue={p.instructions}
                    />
                    <button className={btn}>Save guidance</button>
                  </form>
                  <div className={row}>
                    <h3 className="mr-auto font-semibold">Conversations</h3>
                    <button className={primary} onClick={() => send('newChat')}>
                      New chat
                    </button>
                  </div>
                  {info.chats.map((t) => (
                    <div className={row} key={t.id}>
                      <Link href={'/chat?thread=' + encodeURIComponent(t.id)} className={link + ' mr-auto'}>
                        {t.title}
                      </Link>
                      <button className={btn} onClick={() => send('unlink', { thread: t.id })}>
                        Unlink
                      </button>
                    </div>
                  ))}
                  {!!info.available.length && (
                    <form
                      className={row}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void send('link', { thread: new FormData(e.currentTarget).get('thread') });
                      }}
                    >
                      <select className={field} name="thread" aria-label="Existing chat">
                        {info.available.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title}
                          </option>
                        ))}
                      </select>
                      <button className={btn}>Link existing chat</button>
                    </form>
                  )}
                  <p className="text-xs text-slate-600">
                    Selected-source chats stay restricted. Unlinking ends future retrieval. Saved copies and
                    previous answers remain.
                  </p>
                </section>
                {info.handover&&<Handover info={info} key={p.id+'-handover-'+p.version}/>}
                {info.integration&&<Definitions key={p.id+'-'+p.version} info={info} send={send}/>}
                <section className={card}>
                  <h2 className={title}>Project files</h2>
                  <p>
                    Linked chat files are available until expiry or removal. Save a copy to keep an
                    independent version.
                  </p>
                  <input
                    aria-label="Add project file"
                    type="file"
                    className={field}
                    accept=".xlsx,.pptx,.docx,.pdf,.txt,.csv,.json,.md"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 4 * 1024 * 1024) {
                        warn('Project uploads are limited to 4 MiB.');
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () =>
                        void send('upload', { name: file.name, data: String(reader.result).split(',')[1] });
                      reader.readAsDataURL(file);
                    }}
                  />
                  <div className="max-h-96 space-y-3 overflow-y-auto">
                    {info.files.map((f) => (
                      <div className={row} key={f.id}>
                        <div className="mr-auto min-w-0 break-all">
                          <a className={link} href={download(f.id)}>
                            {f.name} · v{f.revision}
                            {f.stale ? ' · Inactive version' : f.pinned ? ' · Pinned source' : ''}
                          </a>
                          <div className="text-xs text-slate-600">
                            {f.origin} · {f.digest.slice(0, 10)} {f.indexing && '· Index ' + f.indexing}
                          </div>
                        </div>
                        {f.checks?.map((check,i)=><details key={i} className="w-full">
                          <summary>{i?'Previous':'Latest'} file review · {check.results.filter(r=>r.status==='passed').length} of {check.results.length} checks passed</summary>
                          {check.results.map(r=><p key={r.name}>{r.name} · {r.status} · {r.detail}</p>)}
                        </details>)}
                        {!f.stale && /\.(pptx|xlsx|docx|pdf|md)$/i.test(f.name)&&<button className={btn} onClick={()=>send('reviewFile',{file:f.id})}>Review this revision</button>}
                        {['failed', 'partial'].includes(f.indexing || '') && (
                          <button className={btn} onClick={() => send('retryIndex', { file: f.id })}>
                            Retry indexing
                          </button>
                        )}
                        {!f.derived && (
                          <button
                            className={btn}
                            onClick={() => send(f.pinned ? 'unpin' : 'pin', { file: f.id })}
                          >
                            {f.pinned ? 'Use latest' : 'Pin source'}
                          </button>
                        )}
                        {info.dev && !f.stale && f.name.toLowerCase().endsWith('.xlsx') && (
                          <button className={btn} onClick={() => send('design', { file: f.id })}>
                            Import design
                          </button>
                        )}
                        <button
                          className={btn}
                          onClick={() => {
                            if (window.confirm('Remove this saved version?'))
                              void send('remove', { file: f.id });
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                  <details>
                    <summary className="cursor-pointer font-medium">
                      Linked chat sources ({info.candidates.length})
                    </summary>
                    {info.candidates.map((f) => (
                      <div key={f.kind + f.id} className={row + ' my-2'}>
                        <span className="mr-auto break-all">
                          {f.filename} · {f.kind} {f.indexing && '· Index ' + f.indexing}
                          {f.manifest && (
                            <span className="block text-xs">
                              Project v{f.manifest.version} · {f.manifest.files.length} file references ·{' '}
                              {f.manifest.chats.length} chat excerpts
                            </span>
                          )}
                        </span>
                        <button className={btn} onClick={() => send('retain', { kind: f.kind, file: f.id })}>
                          Save copy
                        </button>
                      </div>
                    ))}
                  </details>
                </section>
              </div>
              {!!info.chats.length && (
                <section className={card}>
                  <h2 className={title}>Check what Chat can find</h2>
                  <p>
                    Preview project evidence before sending a question. The active chat also uses its own
                    history and uploads.
                  </p>
                  <form
                    className={row}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void send('check', { thread: chat, query });
                    }}
                  >
                    <select
                      aria-label="Receiving chat"
                      className={field + ' max-w-xs'}
                      value={chat}
                      onChange={(e) => {
                        choose(e.target.value);
                        show(undefined);
                      }}
                    >
                      {info.chats.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                    <input
                      className={field + ' flex-1'}
                      aria-label="Question"
                      value={query}
                      placeholder="Question or keywords"
                      maxLength={2000}
                      onChange={(e) => {
                        ask(e.target.value);
                        show(undefined);
                      }}
                      required
                    />
                    <button className={btn}>Check context</button>
                  </form>
                  {evidence === null && <p>No additional context available.</p>}
                  {evidence && (
                    <div className="space-y-3">
                      <p className="text-sm text-slate-600">
                        {evidence.stats.durationMs} ms · {evidence.stats.indexed} of{' '}
                        {evidence.stats.candidates} files indexed · {evidence.stats.partial} partial ·{' '}
                        {evidence.stats.skipped} skipped · {evidence.stats.unavailable} unavailable
                      </p>
                      {!!evidence.stats.alternatives && (
                        <p>
                          Some files share a name. Saved versions take priority, followed by the latest chat
                          copy. Pin a saved version to choose it.
                        </p>
                      )}
                      {evidence.prior.map((r) => (
                        <div key={r.id + r.role}>
                          <b>
                            {r.title} · {r.role} · {new Date(r.created).toLocaleDateString()}
                          </b>
                          <p>{r.quote}</p>
                        </div>
                      ))}
                      {evidence.evidence.map((r) => (
                        <div key={r.documentId}>
                          <b>
                            {evidence.files.find((x) => x.documentId === r.documentId)?.filename ||
                              r.documentId}{' '}
                            · {r.page ? 'Page or sheet ' + r.page : 'Unavailable'} {r.match && '· ' + r.match}
                          </b>
                          <pre className="whitespace-pre-wrap break-all">{r.quote}</pre>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
              {info.dev && (
                <section className={card}>
                  <h2 className={title}>Dev solution</h2>
                  <p>
                    Start with a sample or import a project workbook. Each saved design includes an editable
                    JSON file and an Excel template.
                  </p>
                  <div className={row}>
                    <button className={btn} onClick={() => send('design', { example: 'pilot' })}>
                      New CBOB version
                    </button>
                    <button className={btn} onClick={() => send('design',{example:'bfiu'})}>New BFIU test version · Synthetic</button>
                    <button className={btn} onClick={() => send('design', { example: 'operations' })}>
                      New dispatch version
                    </button>
                  </div>
                  {info.reviews.map((r) => (
                    <div key={r.id} className={row}>
                      {r.title} · v{r.version}
                      {r.linked ? (
                        <Link href="/dev" className={link}>
                          Linked review
                        </Link>
                      ) : (
                        <button className={btn} onClick={() => send('review', { review: r.id })}>
                          Link review
                        </button>
                      )}
                    </div>
                  ))}
                  {d && (
                    <>
                      <h3 className="font-semibold">
                        {d.model.name} · Design {d.revision}
                      </h3>
                      <p className="break-all">{d.source}</p>
                      <p>
                        {d.model.datasets.length} datasets · {d.model.fields.length} fields ·{' '}
                        {d.model.metrics.length} measures
                      </p>
                      {info.impact && d.revision > 1 && (
                        <p>
                          Recheck {info.impact.metrics.length} changed measures and all earlier Sites and
                          decks. Affected views include {info.impact.views.join(', ') || 'shared data'}.
                        </p>
                      )}
                      <details>
                        <summary>Architecture and calculations</summary>
                        {d.model.flows.map((f, i) => (
                          <p key={i}>
                            {f.state} · {f.from} → {f.interface} → {f.to}
                          </p>
                        ))}
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            try {
                              void send('design', {
                                model: JSON.parse(String(new FormData(e.currentTarget).get('model'))),
                              });
                            } catch {
                              warn('Check JSON syntax');
                            }
                          }}
                        >
                          <textarea
                            className={field + ' font-mono text-xs'}
                            rows={14}
                            aria-label="Solution JSON"
                            name="model"
                            defaultValue={JSON.stringify(d.model, null, 2)}
                          />
                          <button className={btn}>Save new version</button>
                        </form>
                      </details>
                      <details>
                        <summary>
                          Calculation tests · {info.report?.passed ? 'Passed' : 'Review required'}
                        </summary>
                        {info.report?.checks.map((x, i) => (
                          <p className={x.pass ? '' : 'text-red-800'} key={i}>
                            {x.test} · {x.actual} {x.pass ? '✓' : 'Expected ' + x.expected}
                          </p>
                        ))}
                      </details>
                      <div className={row}>
                        {d.stale ? (
                          'Source updated. Import the latest workbook to refresh this design.'
                        ) : !d.approved ? (
                          <button
                            disabled={!info.report?.passed}
                            className={primary}
                            onClick={() => send('approve', { refresh: true })}
                          >
                            {info.prototypes &&
                            info.sites.some(
                              (s) => s.linked && s.required && s.head === s.draft_revision &&
                                s.revision != null && s.revision < d.revision,
                            )
                              ? 'Approve and refresh generated drafts'
                              : 'Approve design'}
                          </button>
                        ) : (
                          <>
                            <button
                              className={btn}
                              onClick={() =>
                                run(async () =>
                                  preview((await api('?id=' + p.id + '&preview=' + d.revision)).html),
                                )
                              }
                            >
                              Preview design
                            </button>
                            {info.prototypes && (
                              <button className={primary} onClick={() => send('build')}>
                                Create private Site draft
                              </button>
                            )}
                            {info.draftBlock && (
                              <p className="basis-full text-slate-600">
                                Private Site builds are unavailable. {info.draftBlock} Use Preview design to
                                test the current dashboard. Existing Sites keep their saved code.
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  )}
                  {html && (
                    <div ref={frame} className="overflow-auto bg-white">
                      <div className={row}>
                        {[360, 768, 1280, 1440].map((w) => (
                          <button key={w} className={btn} onClick={() => resize(w)}>
                            {w}px
                          </button>
                        ))}
                        <button className={btn} onClick={() => frame.current?.requestFullscreen()}>
                          Fullscreen
                        </button>
                      </div>
                      <iframe
                        title="Private solution preview"
                        width={width}
                        height={800}
                        sandbox={previewSandbox}
                        srcDoc={interactivePreview(html)}
                      />
                    </div>
                  )}
                </section>
              )}
              {!!info.sites.length && (
                <section className={card}>
                  <h2 className={title}>Sites</h2>
                  {d?.approved && !d.stale && (
                    <p className="text-slate-600">
                      Linking adds a reference and leaves the Site unchanged.
                      {info.prototypes && ' Link a private preview to rebuild it from this design.'}
                    </p>
                  )}
                  {info.sites.map((s) => (
                    <div key={s.id + ':' + s.version + ':' + d?.revision} className={row}>
                      <Link className={link} href={'/sites?edit=' + encodeURIComponent(s.subdomain)}>
                        {s.name}
                      </Link>
                      {!s.linked ? (
                        <button className={btn} onClick={() => send('site', { site: s.id })}>
                          Link Site
                        </button>
                      ) : info.prototypes && !d?.stale && s.head && s.head === s.draft_revision && s.revision === d?.revision ? (
                        <>
                          <button className={btn} onClick={() => send('verify', { site: s.id })}>
                            {s.refresh_deck ? 'Verify and refresh briefing' : 'Run browser tests'}
                          </button>
                          {s.report && (
                            <details>
                              <summary>
                                {s.report.passed ? 'Browser tests passed' : 'Review failures'}
                              </summary>
                              {s.report.screens.map((v) => (
                                <a className={link + ' mr-3'} key={v.width} href={download(v.file)}>
                                  {v.width}px
                                </a>
                              ))}
                              {s.report.answers.map((v, i) => (
                                <p key={i}>
                                  {v.pass ? '✓' : '✗'} {v.question} · {v.actual}
                                </p>
                              ))}
                            </details>
                          )}
                          {s.report?.presentation?.checks && <div className="text-xs">
                            {Object.entries(s.report.presentation.checks).map(([key,state])=><span className="mr-3" key={key}>{key} · {state.replaceAll('_',' ')}</span>)}
                            {s.report.presentation.issues.slice(0,5).map((v,i)=><p key={i}>{v}</p>)}
                          </div>}
                          {s.report?.presentation?.attempts?.map((run,i)=><details key={i}>
                            <summary>Presentation check {i+1} · {run.verified} · {run.passed?'Passed':'Needs review'}</summary>
                            <code className="break-all">{run.digest}</code>
                            {run.issues.map((issue,j)=><p key={j}>{issue}</p>)}
                          </details>)}
                          {s.report?.presentation && (
                            <span>
                              {s.report.presentation.passed
                                ? 'Presentation render passed'
                                : 'Draft · '+s.report.presentation.issues.join(' ')}
                              {' '}{s.report.presentation.repairs?.join(' ')} {' '}{s.report.presentation.warnings?.join(' ')}
                            </span>
                          )}
                          {s.report?.passed && (
                            <div className="flex flex-wrap gap-2">
                              <button className={btn} onClick={() => send('deck',{site:s.id,purpose:'solution'})}>Solution design and architecture</button>
                              <button className={btn} onClick={() => send('deck',{site:s.id,purpose:'performance'})}>Performance and KPI architecture</button>
                              <button className={btn} onClick={() => send('deck', { site: s.id, purpose:'pitch' })}>Create leadership pitch</button>
                              <button className={btn} onClick={() => send('deck', { site: s.id, purpose:'review' })}>Create operational review</button>
                              <button className={btn} disabled={busy} onClick={() => run(async () => {
                                const r=await fetch('/api/user/sites',{method:'POST',headers:{'Content-Type':'application/json'},
                                  body:JSON.stringify({action:'preview',id:s.id,version:s.version})});
                                const data=await r.json();
                                if(!r.ok || !data.previewUrl)throw Error(data.error || 'Private preview unavailable');
                                setDemo({id:s.id,head:s.head!,url:data.previewUrl});
                              })}>Prepare private demo</button>
                              {demo?.id===s.id && demo.head===s.head && <a className={link} target="_blank" rel="noopener noreferrer" href={demo.url}>Open dashboard · private for 30 minutes</a>}
                            </div>
                          )}
                        </>
                      ) : s.head && s.revision !== d?.revision ? (
                        'Earlier revision'
                      ) : (
                        'Linked'
                      )}
                      {info.prototypes && d?.approved && !d.stale && info.report?.passed && (
                        <DraftUpdate site={s} design={d} send={send} />
                      )}
                    </div>
                  ))}
                </section>
              )}
              <details className={card}>
                <summary>Activity and versions</summary>
                {info.activity.map((r) => (
                  <p key={r.revision}>
                    {r.revision} · {r.action} · {new Date(r.created).toLocaleString()}
                  </p>
                ))}
              </details>
            </div>
          )}
        </fieldset>
      </div>
    </main>
  );
}
