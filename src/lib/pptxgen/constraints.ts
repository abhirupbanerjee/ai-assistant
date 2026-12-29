import { MAX_SLIDES } from './budget';
import type { Frame } from './storyboard';
import { fit, headerExtra } from './measure';

// Read the original request, never a tool-provided count or a retrieved source.
export function slideBounds(request: string, maximum = MAX_SLIDES) {
  // Later instructions supersede the original brief during a retry.
  // A ceiling can also follow the noun, e.g. "restrict total slides to 50 or less".
  request = request
    .replace(/\b(?:restrict|limit|cap|keep)\s+(?:the\s+)?(?:total\s+)?(?:slides?|slide count)\s+(?:to|at)\s+(\d{1,3})\b(?:\s+slides?)?/gi, 'at most $1 slides')
    .replace(/\b(?:restrict|limit|cap|keep)\s+(?:the\s+)?(?:deck|presentation|it)\s+(?:to|at)\s+(\d{1,3})\s+slides?\b/gi, 'at most $1 slides')
    .replace(/\b(\d{1,3})\s+slides?\s+(?:or\s+(?:less|fewer)|max(?:imum)?|at most)\b/gi, 'at most $1 slides')
    .replace(/\b(?:under|fewer than|less than)\s+(\d{1,3})\s+slides?\b/gi,
      (_, n) => 'at most ' + Math.max(0, Number(n)-1) + ' slides')
    .replace(/\bmax\.?\s*(?:of\s+)?(\d{1,3})\s+slides?\b/gi, 'at most $1 slides');
  const counts = [...request.matchAll(/\b(?:(up to|at most|maximum(?: of)?|no more than|at least|minimum(?: of)?|exactly|about|around|roughly|between)\s+)?(\d{1,3})(?:\s*(?:[-–—]|to|through|and)\s*(\d{1,3}))?[ -]+(?:(?:concise|short|powerpoint|pptx|architecture|presentation|summary|executive|technical|detailed|content|total|board|briefing|landscape|widescreen|review|business|strategy|key|main)[ -]+){0,4}slides?\b/gi)];
  const single = counts.at(-1);
  const range = single?.[3] ? [single[0],single[2],single[3]] : undefined;
  const count = Number(single?.[2]);
  const qualifier = single?.[1] || '';
  let min = 1,
    max = Math.min(maximum, MAX_SLIDES);
  if (range) {
    min = Number(range[1]);
    max = Math.min(max, Number(range[2]));
  } else if (single && !/about|around|roughly/i.test(qualifier)) {
    if (!/up to|at most|maximum|no more/i.test(qualifier)) min = count;
    if (!/at least|minimum/i.test(qualifier)) max = Math.min(max, count);
  }
  const pinned = [...request.matchAll(/\bslide\s+(\d{1,3})\b/gi)].map((m) => Number(m[1]));
  return { min, max, pinned };
}

// Measure against the same row geometry and minimum font sizes as renderBody.
export function planAgenda(s: Frame, font: string, repairs: string[], page: number) {
  const data = s.agendaData;
  if (!data?.items.length) throw Error('Missing agenda topics.');
  const height = 5 - (s.description ? 2.03 : 1.56) - headerExtra(s.title, font);
  for (const summaries of [true, false]) {
    for (const cols of [1, 2, 3]) {
      const h = height / Math.ceil(data.items.length / cols) - 0.06;
      const w = 9.24 / cols - 0.24 - (data.numbered === false ? 0 : 0.56);
      if (
        !data.items.every((v, i) => {
          const detail = summaries && v.description;
          return (
            v.title?.trim() &&
            fit(v.title, font, w, detail ? h * 0.56 : h, 17, 12, true) &&
            (data.numbered === false || fit(String(v.number ?? i + 1), font, 0.48, h, 18, 11, true)) &&
            (!detail || fit(detail, font, w, h * 0.44, 13, 10))
          );
        })
      )
        continue;
      if (!summaries) {
        s.speakerNotes = [
          s.speakerNotes,
          ...data.items.filter((v) => v.description).map((v) => v.title + ' — ' + v.description),
        ]
          .filter(Boolean)
          .join('\n');
        s.agendaData = { ...data, items: data.items.map((v) => ({ ...v, description: undefined })) };
        repairs.push('Moved agenda descriptions to notes on slide ' + page + '.');
      }
      if (cols > 1) repairs.push('Arranged slide ' + page + ' in ' + cols + ' agenda columns.');
      return cols;
    }
  }
  throw Error('Slide ' + page + ' needs more room for agenda topics. Shorten topic titles.');
}
