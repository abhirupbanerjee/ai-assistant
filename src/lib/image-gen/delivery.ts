import type { OutputIntent } from './intent';
import type { ImageGenResponse } from '@/types/image-gen';

type Fact = { source: string; text: string };
export type ImageBrief = {
  key: string;
  architecture: boolean;
  png: boolean;
  svg?: boolean;
  includePng?: boolean;
  inventory: Fact[];
  links: string[];
};
type Slot = { key: string; call?: string; url?: string; status: string };
const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const arrows = (s: string) => s.replace(/\s*(?:-+>|→)\s*/g, ' → ');
const linkList = (s: string) =>
  arrows(s)
    .split(/[\n.;]/)
    .flatMap((line) => {
      const parts = line
        .trim()
        .replace(/^.*?[:]\s*/, '')
        .split(' → ');
      return parts.slice(1).map((p, i) => parts[i] + ' → ' + p);
    });
export function architectureIssues(brief: ImageBrief, visible: string[], related: string[] = []) {
  if (!brief.architecture && !brief.links.length) return [];
  const issues: string[] = [];
  const lines = visible.map(arrows);
  if (brief.architecture && !brief.inventory.length && !brief.links.length)
    issues.push('No supporting source could be verified for this architecture view.');
  if (!lines.length) issues.push('The reviewer did not transcribe visible architecture labels.');
  for (const link of brief.links) {
    const [from, to] = link.split(' → ');
    if (!lines.some((l) => l.includes(link)) || lines.some((l) => l.includes(to + ' → ' + from)))
      issues.push('Unconfirmed direction or label for ' + link);
  }
  if (brief.links.length) {
    const labels = new Set(brief.links.flatMap((link) => link.split(' → ')));
    const unexpected = lines.some((line) =>
      line.includes(' → ')
        ? linkList(line).some((link) => !brief.links.includes(link))
        : !labels.has(line.trim()),
    );
    if (unexpected) issues.push('Unexpected labels or links outside the requested chain.');
  }
  const evidence = brief.inventory.map((f) => f.text).join('\n');
  // Compare literal links and version labels, without treating arbitrary prose as a graph.
  const known = [...related.flatMap((s) => s.split('\n')), ...brief.inventory.map((f) => f.text)];
  const previous = new Set(known.flatMap(linkList));
  const version = /^([\w .-]{1,48}?)\s+v?(\d+(?:\.\d+){1,3})$/i;
  for (const line of lines) {
    for (const link of linkList(line)) {
      const reverse = link.split(' → ').reverse().join(' → ');
      if (previous.has(reverse) && !previous.has(link))
        issues.push('Connection conflicts with another view or source: ' + link);
    }
    const match = line.match(version);
    if (
      match &&
      known.some((k) => {
        const v = k.match(version);
        return v && normalize(v[1]) === normalize(match[1]) && v[2] !== match[2];
      })
    )
      issues.push('Conflicting version for ' + match[1]);
  }
  if (
    /\b(?:application requires postgresql|postgresql (?:is|for) (?:the )?(?:main|core|application)|(?:main|core|application) (?:database|store).{0,12}postgresql)\b/i.test(
      evidence,
    )
  ) {
    if (
      lines.some(
        (line) =>
          /sqlite/i.test(line) &&
          (!/\b(?:hosted|sites?|previews?)\b/i.test(line) ||
            /postgresql\s*(?:or|\/)\s*sqlite|sqlite\s*(?:or|\/)\s*postgresql|(?:core|main|application) (?:store|database)/i.test(
              line,
            )),
      )
    )
      issues.push(
        'SQLite conflicts with the verified PostgreSQL application store. Check hosted-site and preview boundaries.',
      );
  }
  return issues;
}

// Only exact supporting excerpts provided in image tool arguments are shared.
// Never inject full retrieved documents, other prompts or tool results into an image.
export class ImageDelivery {
  slots: Slot[];
  private seen = new Set<string>();
  private sources: Fact[] = [];
  private inventory: Fact[] = [];
  private links: string[] = [];
  constructor(
    readonly intent: OutputIntent,
    request: string,
  ) {
    this.slots = intent.views.map((key) => ({ key, status: 'Missing' }));
    this.source('Request', request);
    this.links = linkList(
      arrows(request)
        .replace(/^[^→]*(?:showing|show|of|for|with|draw)\s+(?=[^→\n]*[→-])/i, '')
        .replace(/^.*?[:]\s*/, ''),
    );
  }
  source(source: string, text: string) {
    if (!text || this.sources.length >= 64) return;
    this.sources.push({ source, text: normalize(text.slice(0, 100000).replace(/\\n/g, ' ')) });
  }
  skip(id: string) {
    const slot = this.slots.find((s) => s.call === id);
    if (slot) slot.status = 'Missing. The tool budget was reached before generation.';
  }
  get missing() {
    return this.slots.filter((s) => !s.call).map((s) => s.key);
  }
  get started() {
    return this.slots.some((s) => s.call);
  }
  instruction() {
    return (
      'After authorized research, call image_gen once per requested view in a single batch. Set view to each exact key in ' +
      JSON.stringify(this.missing) +
      '. Never combine views, repeat a view or substitute another format. ' +
      (this.intent.svg
        ? 'Generate editable SVG only. Any requested PNG copy is rendered automatically. '
        : '') +
      (this.intent.architecture
        ? 'Use one shared inventory. Supply evidence as exact short quotes from the user, repository or retrieved sources supporting labels, directed relationships, versions and boundaries. Include evidence for all views in the first call. Do not add unsupported metrics or services.'
        : '')
    );
  }
  reserve(id: string, raw: string): ImageBrief | undefined {
    let args;
    try {
      args = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof args?.prompt !== 'string' || !args.prompt.trim()) return;
    const key = typeof args.view === 'string' ? normalize(args.view) : '';
    const matches = this.slots.filter((s) => normalize(args.prompt).includes(s.key));
    const slot = key
      ? this.slots.find((s) => s.key === key)
      : this.slots.length === 1
        ? this.slots[0]
        : matches.length === 1
          ? matches[0]
          : this.slots.every((s) => /^image \d+$/.test(s.key))
            ? this.slots.find((s) => !s.call)
            : undefined;
    if (!slot || slot.call) return;
    slot.call = id;
    slot.status = 'Unconfirmed. Check attachments before retrying.';
    if (this.intent.architecture && Array.isArray(args.evidence)) {
      for (const text of args.evidence.slice(0, 24)) {
        if (typeof text !== 'string' || text.length < 3 || text.length > 240 || this.inventory.length >= 24)
          continue;
        const source = this.sources.find((s) => s.text.includes(normalize(text)));
        if (source && !this.inventory.some((f) => f.text === text))
          this.inventory.push({ source: source.source, text });
      }
    }
    return {
      key: slot.key,
      architecture: this.intent.architecture,
      png: this.intent.png,
      svg: this.intent.svg,
      includePng: this.intent.includePng,
      inventory: this.inventory,
      links: this.links,
    };
  }
  receipt(id: string, r: ImageGenResponse) {
    const slot = this.slots.find((s) => s.call === id);
    if (!slot) return false;
    const hint = r.imageHint;
    const doc = hint?.url?.match(/^\/api\/(?:workspace-)?documents\/([1-9]\d*)\/download$/);
    if (
      !r.success ||
      (this.intent.svg && r.metadata?.diagnostics?.format !== 'svg') ||
      (this.intent.includePng && r.metadata?.diagnostics?.includePng !== true) ||
      !doc ||
      !hint?.id ||
      !(hint.width > 0 && hint.height > 0) ||
      !r.digest ||
      r.digest !== r.review?.digest ||
      r.metadata?.provider === 'ascii' ||
      r.metadata?.view !== slot.key
    ) {
      if (!r.success && r.error?.code === 'GENERATION_ERROR') slot.status = 'Failed. ' + r.error.message;
      return false;
    }
    const keys = ['doc:' + doc[1], 'id:' + hint.id, 'url:' + hint.url, 'digest:' + r.digest];
    if (keys.some((k) => this.seen.has(k))) {
      slot.status = 'Duplicate output. No distinct image verified.';
      // A separately persisted duplicate still belongs to this message. Retain it
      // as a draft so the checkpoint can link the file without counting it twice.
      if (keys.slice(0, 3).every((k) => !this.seen.has(k))) {
        slot.url = hint.url;
        keys.forEach((k) => this.seen.add(k));
      }
      return false;
    }
    keys.forEach((k) => this.seen.add(k));
    slot.url = hint.url;
    slot.status =
      r.review.passed && r.review.verified === 'render'
        ? 'Verified'
        : 'Draft. ' + (r.review.issues?.[0] || 'Review incomplete.');
    return true;
  }
  isDuplicate(url?: string) {
    return !!url && this.slots.some((s) => s.url === url && s.status.startsWith('Duplicate'));
  }
  summary() {
    return this.slots
      .map(
        (s) =>
          '- ' +
          (s.url ? '[' + s.key + '](' + s.url + ')' : s.key) +
          (s.url && this.intent.includePng ? ' · [PNG](' + s.url + '?format=png)' : '') +
          ' — ' +
          s.status,
      )
      .join('\n');
  }
}
