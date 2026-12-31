import type { RunEvent } from './catalogue';

// A single plain-text finding for live Chat. Never render model Markdown, raw
// tool output or links in the progress strip. Full findings stay in Run history.
export function findingSummary(text: string, fallback: string) {
  const line = text.slice(0, 3000).split(/\r?\n/)
    .map(s => s.trim())
    .find(s => s.length >= 10 && !/^(?:#|\||```|[\[{]|https?:|<)/i.test(s));
  const plain = line?.replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+|<[^>]*>|\[[\d, S]+\]|[*_`]+/gi, '')
    .replace(/^(?:[-•+] |\d+[.)] )/, '').replace(/\s+/g, ' ').trim();
  if (!plain || plain.length < 10) return fallback;
  if (plain.length <= 200) return plain;
  const sentence = plain.match(/^.{25,196}?[.!?](?=\s)/)?.[0];
  return sentence ?? plain.slice(0, 197).replace(/\s+\S*$/, '') + '…';
}

export function specialistStatus(event: RunEvent) {
  const step = event.step ? ' · Step ' + event.step + ' of ' + event.total : '';
  const revision = event.revision ? ' · Revision ' + event.revision : '';
  switch (event.state) {
    case 'started': return 'Starting ' + event.name;
    case 'step_started': return event.name + step + revision;
    case 'step_completed': return event.name + ' finished' + revision;
    case 'revision_requested': return event.name + ' requested a revision';
    case 'completed': return 'Preparing the final response';
    case 'needs_input': return event.name + ' needs your input';
    case 'blocked': return event.name + ' blocked';
    case 'failed': return event.name + ' stopped';
  }
}

// Capture transitions in Operations as well as the current step in the header.
// The handover text may quote an intermediate draft. Only log the routing.
export function specialistOperation(event: RunEvent, timestamp: number) {
  const h = event.handover;
  const message = h
    ? h.from + ' → ' + h.to + (h.revising ? ' · Revision ' + h.revision + ' requested' : '')
    : specialistStatus(event);
  return { category: 'agent' as const, message, timestamp };
}
