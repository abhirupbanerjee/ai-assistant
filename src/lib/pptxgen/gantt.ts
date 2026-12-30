import type { TimelineEvent, TimelineSlideData } from '@/types/pptx-gen';
import type { Diagram, Part } from './diagram';
import { fit } from './measure';

const markers = {
  work: ['Work', 'rect', 'accent'],
  meeting: ['Meeting', 'ellipse', 'muted'],
  delivery: ['Deliverable', 'flowChartDocument', 'accent'],
  milestone: ['Milestone', 'diamond', 'ink'],
} as const;
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
type Kind = keyof typeof markers;

// Dates are inclusive, one-based project periods. Never infer durations or
// approval dates from the order or spacing of ordinary roadmap events.
export function spans(event: TimelineEvent, periods: number) {
  if (!event.kind || !Object.hasOwn(markers, event.kind)) throw Error('Specify the Gantt row kind.');
  let last = 0;
  return event.date.split(',').map((part) => {
    const match = /^(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?$/.exec(part.trim());
    if (!match) throw Error('Use numbered Gantt periods, for example 2-6 or 2,6,10.');
    const start = Number(match[1]),
      end = Number(match[2] ?? match[1]);
    if (start <= last || end < start || end > periods)
      throw Error('Gantt periods must be in order, without overlap and inside the project.');
    last = end;
    return { start, end };
  });
}

// Keep each phase together. The source order resolves ties within a period.
// Project-wide meetings sit below the phases and keep their actual dates.
export function orderedRows(rows: TimelineEvent[], periods: number) {
  const groups = new Map<string, { row: TimelineEvent; first: number }[]>();
  for (const row of rows) {
    const first = spans(row, periods)[0].start;
    const key = row.phase ?? '';
    const group = groups.get(key) ?? [];
    group.push({ row, first });
    groups.set(key, group);
  }
  return Array.from(groups.values(), (group) => {
    group.sort((a, b) => a.first - b.first);
    const ongoing = group.every(({ row }) => !row.phase && row.kind === 'meeting');
    return { first: ongoing ? periods + 1 : group[0].first, group };
  })
    .sort((a, b) => a.first - b.first)
    .flatMap((g) => g.group.map((v) => v.row));
}

export function ganttDiagram(t: TimelineSlideData, font: string, top: number): Diagram {
  const { periods, unit, startMonth } = t.gantt!;
  if (t.orientation === 'vertical') throw Error('A Gantt chart uses a horizontal time axis.');
  if (unit === 'week' && startMonth !== undefined) throw Error('Use startMonth only for a monthly Gantt.');
  const parts: Part[] = [];
  const diagram: Diagram = { bodyTop: top, font, parts, groups: new Map(), wires: [] };
  const phased = t.events.some((row) => row.phase);
  const labelX = phased ? 1.84 : 0.55;
  const left = phased ? 3.87 : 3.12,
    pitch = (9.5 - left) / periods,
    grid = top + 0.67;
  const height = (5 - grid) / t.events.length;
  if (height < 0.189) throw Error('Gantt needs more room for schedule rows.');
  function text(
    name: string,
    value: string,
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    bold = false,
    center = false,
    group?: string,
  ) {
    const f = fit(value, font, w, h, size, center ? 9 : 10, bold);
    if (!f) throw Error('Gantt needs more room for ' + name + '. Shorten the row label.');
    parts.push({ name, x, y, w, h, kind: 'text', color: 'ink', ...f, bold, center, group });
  }
  function mark(name: string, key: Kind, x: number, y: number, w: number, h: number, group?: string) {
    const [, kind, color] = markers[key];
    parts.push({ name, x, y, w, h, kind, color, group });
  }
  (Object.keys(markers) as Kind[]).forEach((key, i) => {
    const x = 0.5 + 2.29 * i;
    const w = key === 'work' ? 0.32 : 0.18,
      h = key === 'work' ? 0.12 : 0.18;
    mark('Legend ' + key, key, x, top + 0.135 - h / 2, w, h);
    text('Legend label ' + key, markers[key][0], x + w + 0.09, top, 1.76, 0.27, 12);
  });
  parts.push({ name: 'Scale band', kind: 'rect', color: 'tint', x: 0.5, y: top + 0.32, w: 9, h: 0.35 });
  if (phased) text('Phase heading', 'Phase', 0.57, top + 0.32, 1.18, 0.35, 12, true);
  text(
    'Project unit',
    unit === 'week' ? 'Activity by week' : 'Activity by month',
    labelX,
    top + 0.32,
    left - labelX - 0.04,
    0.35,
    12,
    true,
  );
  for (let i = 0; i < periods; i++) {
    const x = left + pitch * i;
    const value = startMonth ? months[(startMonth + i - 1) % 12] : String(i + 1);
    text('Period ' + (i + 1), value, x, top + 0.32, pitch, 0.35, periods > 18 ? 10 : 12, true, true);
    parts.push({
      name: 'Period line ' + (i + 1),
      kind: 'rect',
      color: 'tint',
      x,
      y: grid,
      w: 0.012,
      h: 5 - grid,
    });
  }
  t.events.forEach((event, i) => {
    const y = grid + i * height,
      cy = y + height / 2,
      key = event.kind!;
    const group = 'Schedule row ' + (i + 1);
    const x = labelX - 0.05;
    diagram.groups.set(group, { x, y, w: 9.5 - x, h: height });
    const newPhase = phased && (!i || t.events[i - 1].phase !== event.phase);
    if (newPhase) {
      let end = i + 1;
      while (end < t.events.length && t.events[end].phase === event.phase) end++;
      const h = (end - i) * height;
      const label =
        event.phase || (t.events.slice(i, end).every((e) => e.kind === 'meeting') ? 'Reviews' : '');
      if (label) {
        parts.push({
          name: 'Phase band ' + i,
          kind: 'rect',
          color: 'tint',
          x: 0.5,
          y: y + 0.018,
          w: 1.25,
          h: h - 0.025,
        });
        text('Phase ' + i, label, 0.56, y, 1.15, h, 12, true);
      }
    }
    if (i)
      parts.push({
        name: 'Schedule rule ' + i,
        kind: 'rect',
        color: newPhase ? 'muted' : 'tint',
        x,
        y,
        w: 9.5 - x,
        h: newPhase ? 0.006 : 0.012,
      });
    const title = [event.title, event.description].filter(Boolean).join(' · ');
    text(
      group + ' label',
      title,
      labelX,
      y + 0.005,
      left - labelX - 0.025,
      height - 0.01,
      12,
      key === 'work',
      false,
      group,
    );
    for (const { start, end } of spans(event, periods)) {
      const size = Math.min(height * 0.69, pitch * 0.75, key === 'meeting' ? 0.128 : 0.19);
      if (key === 'work') {
        const h = Math.min(height * 0.56, 0.19);
        mark(
          group + ' work ' + start + '-' + end,
          key,
          left + pitch * (start - 1) + 0.027,
          cy - h / 2,
          pitch * (end - start + 1) - 0.054,
          h,
          group,
        );
      } else {
        for (let n = start; n <= end; n++)
          mark(
            group + ' ' + key + ' ' + n,
            key,
            left + pitch * (n - 0.5) - size / 2,
            cy - size / 2,
            size,
            size,
            group,
          );
      }
    }
  });
  return diagram;
}
