import { createHash } from 'node:crypto';
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { publicDriveIPv4 } from '../connectors/drive-reader';

type State = 'reachable' | 'stale' | 'unknown';
type Status = { status: number; location?: string };
type Probe = (url: URL, signal: AbortSignal) => Promise<Status>;
type Evidence = { url: string; content?: string };
const recent = new Map<string, { state: State; expires: number }>();
const MAX_LINKS = 24;
const PREVIEW_LIMIT = 10;
const MAX_ACTIVE = 5;

// Only check public HTTPS search results. Never send an arbitrary model URL,
// a private browser observation, credentials or a signed download to a site.
export function probeUrl(raw: string) {
  if (typeof raw !== 'string' || raw.length > 2048) return;
  try {
    const url = new URL(raw);
    const host = url.hostname;
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !host.includes('.') ||
      isIP(host) ||
      host.includes(':') ||
      /\.(?:local|internal|localhost|invalid|test|onion)\.?$/i.test(host)
    )
      return;
    if (
      [...url.searchParams.keys()].some((k) =>
        /token|secret|signature|credential|auth|api[-_]?key|^sig$|session/i.test(k),
      )
    )
      return;
    url.hash = '';
    return url;
  } catch {
    return;
  }
}

// Validate the actual socket address. A separate DNS check followed by a
// second resolution would allow rebinding. Never follow redirects implicitly.
const getStatus: Probe = (url, signal) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'GET',
        agent: false,
        family: 4,
        signal,
        headers: { 'User-Agent': 'CitationLinkCheck/1.0', Accept: '*/*' },
        lookup(host, _options, done) {
          lookup(host, { all: true, family: 4 }, (error, addresses) => {
            if (error || !addresses.length || addresses.some((a) => !publicDriveIPv4(a.address)))
              return done(new Error('Unverified public destination'), '', 4);
            done(null, addresses[0].address, 4);
          });
        },
      },
      (res) => {
        // Some public sites return 404 for HEAD on live articles. Check ordinary
        // GET status but discard the body immediately. No page text goes to the model.
        resolve({ status: res.statusCode ?? 0, location: res.headers.location });
        res.destroy();
      },
    );
    req.on('error', reject);
    req.end();
  });

export async function checkCitation(
  raw: string,
  signal: AbortSignal,
  probe: Probe = getStatus,
): Promise<State> {
  let url = probeUrl(raw);
  try {
    for (let hop = 0; url && hop <= 2; hop++) {
      const { status, location } = await probe(url, signal);
      if (status === 404 || status === 410) return 'stale';
      if (status >= 200 && status < 300) return 'reachable';
      if (!location || ![301, 302, 303, 307, 308].includes(status)) return 'unknown';
      url = probeUrl(new URL(location, url).href);
    }
  } catch {
    /* Bot challenges, DNS/TLS failures and deadlines are inconclusive. */
  }
  return 'unknown';
}

const links = /\[([^\]\n]{1,512})\]\((https?:\/\/(?:[^\s()]|\([^()\s]*\))+)\)/gi;

/** One stream, one evidence allowlist. Prioritize primary sources and completed citations. */
export class CitationHealth {
  private readonly evidence = new Map<string, Evidence>();
  private readonly states = new Map<string, State>();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly replacements = new Map<string, string>();
  private readonly waiting: Array<() => void> = [];
  private active = 0;
  private closed = false;
  private pending = '';
  private readonly cancel = new AbortController();
  private checked = 0;
  private hits = 0;
  private requests = 0;
  private ignored = 0;
  private waitMs = 0;
  private warmed = 0;
  private reviewMs = 0;
  private reviewed = false;
  private readonly cited = new Set<string>();
  private emitFailure?: Error;

  constructor(
    private readonly scope: string,
    private readonly emit?: (text: string) => void,
    private readonly probe: Probe = getStatus,
  ) {}

  private key(url: string) {
    return createHash('sha256')
      .update(JSON.stringify([this.scope, url]))
      .digest('hex');
  }

  register(row: Evidence) {
    const url = probeUrl(row.url)?.href;
    if (!url) return;
    this.evidence.set(url, row);
    const cached = recent.get(this.key(url));
    if (cached && cached.expires > Date.now() && !this.states.has(url)) {
      this.states.set(url, cached.state);
      this.hits++;
    }
  }

  // Some government archives answer slowly even for a permanent 404. Check
  // primary candidates while sibling tool calls are running. Prefer official
  // sources covering distinct terms, so a niche service is not displaced by
  // repeated listings for a high-volume service.
  // DNS and status checks are identical for these and later inline citations.
  preview(raw: string, quick = false) {
    if (this.warmed >= PREVIEW_LIMIT) return;
    let rows;
    let query: string;
    try {
      const data = JSON.parse(raw);
      rows = data?.results;
      query = String(data?.query ?? '');
    } catch {
      return;
    }
    if (!Array.isArray(rows)) return;
    const primary = rows.filter((row) => {
      if (!row?.url || row.error || row.success === false) return false;
      const url = probeUrl(row.url);
      return url && url.pathname !== '/' && /(?:^|\.)(?:gov|gob|govt)(?:\.[a-z]{2})?$/i.test(url.hostname);
    });
    const words = new Set(query.toLowerCase().match(/[\p{L}\d]{4,}/gu));
    // Distinctive names (e.g. mixed-case service names) carry more signal
    // than broad terms such as "applications" or "licensing".
    const names = new Set(
      (query.match(/[\p{L}\d]{4,}/gu) ?? [])
        .filter((term) => /[a-z][A-Z]/.test(term))
        .map((term) => term.toLowerCase()),
    );
    const candidates = primary.map((row) => {
      const url = probeUrl(row.url)!;
      const text = (row.title + ' ' + row.content).toLowerCase();
      const tokens = new Set(text.match(/[\p{L}\d]{4,}/gu));
      const terms = [...words].filter((word) => tokens.has(word));
      return { row, url, terms };
    });
    const covered = new Set<string>();
    for (let i = 0; i < (quick ? 4 : 2) && candidates.length && this.warmed < PREVIEW_LIMIT; i++) {
      const score = (item: (typeof candidates)[number]) =>
        item.terms.reduce((total, w) => total + (covered.has(w) ? 0 : names.has(w) ? 4 : 1), 0) +
        (i === 0 && /^(?:www\.)?(?:gov|gob|govt)\./.test(item.url.hostname) ? 1 : 0);
      candidates.sort((a, b) => score(b) - score(a));
      const best = candidates.shift()!;
      if (!quick && i && !score(best)) break;
      best.terms.forEach((t) => covered.add(t));
      this.register(best.row);
      const url = best.url.href;
      if (!this.states.has(url) && !this.jobs.has(url)) {
        this.warmed++;
        this.start(url);
      }
    }
  }

  // Spend part of the existing grace period before final synthesis. This
  // gives the model a chance to select a working source from the same batch.
  async review() {
    if (this.reviewed || !this.jobs.size) return;
    this.reviewed = true;
    const start = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(this.jobs.values()),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 650);
      }),
    ]);
    clearTimeout(timer);
    this.reviewMs = Date.now() - start;
  }

  reachable(raw: string) {
    const url = probeUrl(raw)?.href;
    return !!url && this.states.get(url) === 'reachable';
  }

  get resolvedCount() {
    return [...this.states.values()].filter((state) => state !== 'unknown').length;
  }

  get staleCount() {
    return [...this.states.values()].filter((state) => state === 'stale').length;
  }

  failedExtraction(row: { url: string; error?: string }) {
    const url = probeUrl(row.url)?.href;
    // Confirm provider failures independently. An extraction error alone can
    // mean an unsupported format or a bot challenge.
    if (url && /\b(?:404|410)\b/i.test(row.error ?? '')) {
      if (this.states.get(url) === 'reachable' && !this.jobs.has(url)) this.states.delete(url);
      this.start(url);
    }
  }

  stale(raw: string) {
    const url = probeUrl(raw)?.href;
    return !!url && this.states.get(url) === 'stale';
  }

  private start(url: string) {
    if (this.closed || this.states.has(url) || this.jobs.has(url) || !this.evidence.has(url)) return;
    if (this.jobs.size >= MAX_LINKS) {
      this.states.set(url, 'unknown');
      this.ignored++;
      return;
    }
    this.jobs.set(
      url,
      new Promise<void>((resolve) => {
        const run = async () => {
          if (this.closed) {
            resolve();
            return;
          }
          this.active++;
          this.checked++;
          const signal = AbortSignal.any([this.cancel.signal, AbortSignal.timeout(9000)]);
          const state = await checkCitation(url, signal, (target, abort) => {
            this.requests++;
            return this.probe(target, abort);
          });
          if (!this.closed) {
            this.states.set(url, state);
            if (state !== 'unknown') {
              if (recent.size >= 2048) recent.delete(recent.keys().next().value!);
              recent.set(this.key(url), {
                state,
                expires: Date.now() + (state === 'stale' ? 120000 : 300000),
              });
            }
          }
          if (state === 'stale' && !this.closed) this.checkAlternative(url);
          this.active--;
          resolve();
          this.waiting.shift()?.();
          if (!this.closed) {
            try {
              this.flush();
            } catch (error) {
              // An emitter may fail asynchronously after a client disconnect.
              this.emitFailure = error instanceof Error ? error : new Error('Citation stream interrupted');
            }
          }
        };
        if (this.active < MAX_ACTIVE) void run();
        else this.waiting.push(run);
      }),
    );
  }

  // A replacement must have independent, identical supporting evidence.
  // Similar titles, related domains or shared keywords are insufficient.
  private checkAlternative(url: string) {
    const original = this.evidence.get(url);
    const text = original?.content?.trim();
    if (!text || text.length < 160) return;
    for (const [other, row] of this.evidence) {
      if (
        other !== url &&
        new URL(other).hostname === new URL(url).hostname &&
        row.content?.trim() === text &&
        this.states.get(other) !== 'stale'
      ) {
        this.replacements.set(url, other);
        this.start(other);
        return;
      }
    }
  }

  private inspect(text: string) {
    for (const match of text.matchAll(links)) {
      const url = probeUrl(match[2])?.href;
      if (url && this.evidence.has(url)) {
        this.cited.add(url);
        this.start(url);
      }
    }
  }

  private render(text: string) {
    return text.replace(links, (whole, label, raw) => {
      if (!this.stale(raw)) return whole;
      const other = this.replacements.get(probeUrl(raw)!.href);
      const replacement = other && this.states.get(other) === 'reachable' ? other : undefined;
      return replacement ? '[' + label + '](' + replacement + ')' : label + ' (source unavailable)';
    });
  }

  // Preserve streaming before the first unresolved citation and absorb
  // split Markdown tokens. Later probes run concurrently while one is pending.
  push(text: string) {
    if (this.emitFailure) throw this.emitFailure;
    if (this.closed || !text) return;
    this.pending += text;
    this.inspect(this.pending);
    this.flush();
  }

  private flush() {
    let cut = this.pending.length;
    if (!this.closed) {
      let end = 0;
      for (const m of this.pending.matchAll(links)) {
        const url = probeUrl(m[2])?.href;
        const pending = url && (this.replacements.get(url) ?? url);
        if (pending && this.jobs.has(pending) && !this.states.has(pending)) {
          cut = m.index!;
          break;
        }
        end = m.index! + m[0].length;
      }
      const open = this.pending.lastIndexOf('[');
      if (
        open >= end &&
        open < cut &&
        this.pending.length - open < 2600 &&
        !this.pending.slice(open).includes('\n')
      )
        cut = open;
    }
    if (!cut) return;
    const ready = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    this.emit?.(this.render(ready));
  }

  async finish(answer: string, graceMs = 1250) {
    this.inspect(answer);
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = async () => {
      let count;
      do {
        count = this.replacements.size;
        const pending = [...this.cited].flatMap((url) => [
          this.jobs.get(url),
          this.jobs.get(this.replacements.get(url) ?? ''),
        ]);
        await Promise.all(pending);
      } while (!this.closed && count !== this.replacements.size);
    };
    await Promise.race([
      settle(),
      new Promise<void>((done) => {
        timer = setTimeout(done, Math.max(0, graceMs - this.reviewMs));
      }),
    ]);
    clearTimeout(timer);
    this.waitMs = Date.now() - started;
    this.closed = true;
    this.waiting.splice(0).forEach((run) => run());
    this.cancel.abort();
    if (this.emitFailure) throw this.emitFailure;
    this.flush();
    return this.render(answer);
  }

  summary() {
    const urls = [...this.jobs.keys()];
    return {
      warmed: this.warmed,
      cited: this.cited.size,
      citedStale: [...this.cited].filter((url) => this.states.get(url) === 'stale').length,
      citedUnknown: [...this.cited].filter(
        (url) => !this.states.has(url) || this.states.get(url) === 'unknown',
      ).length,
      checked: this.checked,
      requests: this.requests,
      cacheHits: this.hits,
      skipped: this.ignored,
      stale: this.staleCount,
      unknown: urls.filter((u) => !this.states.has(u) || this.states.get(u) === 'unknown').length,
      reviewMs: this.reviewMs,
      waitMs: this.waitMs + this.reviewMs,
    };
  }
}
