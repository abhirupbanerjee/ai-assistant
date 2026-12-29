import type { Frame } from './storyboard';
import { fit, headerExtra } from './measure';
import { MAX_SLIDES } from './budget';
import { SlideProblem } from './problem';

type Box = { x: number; y: number; w: number; h: number };
type Field = Box & { name: string; text: string; size: number; min: number; bold: boolean; accent?: string };

export function cellGrid(s: Frame, top: number) {
  const height = 5 - top;
  return function grid<T>(
    items: T[] | undefined,
    cols: number,
    draw: (v: T, x: number, y: number, w: number, h: number, i: number) => void,
  ) {
    if (!items?.length || !Number.isInteger(cols) || cols < 1 || cols > 6)
      throw Error('Missing or invalid data for ' + s.type);
    const pitch = 9.24 / cols,
      row = height / Math.ceil(items.length / cols);
    items.forEach((item, i) =>
      draw(item, 0.5 + (i % cols) * pitch, top + Math.floor(i / cols) * row, pitch - 0.24, row - 0.06, i),
    );
  };
}

// Pagination and PowerPoint use the same cell geometry and font floors.
export function cardLayout(s: Frame, top: number) {
  const height = 5 - top;
  const fields: Field[] = [];
  const backgrounds = new Map<number, Box>();
  function field(
    name: string,
    text: string | undefined,
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    min: number,
    bold: boolean,
    accent?: string,
  ) {
    if (text) fields.push({ name, text, x, y, w, h, size, min, bold, accent });
  }
  const grid = cellGrid(s, top);
  if (s.type === 'metric-cards' && s.metricCardsData) {
    const d = s.metricCardsData;
    const split = s.layout && s.layout !== 'full',
      upper = s.layout === 'split-top',
      right = s.layout === 'split-right';
    if (split)
      field(
        'Context',
        s.description || s.content,
        upper || right ? 0.5 : 5.8,
        top,
        upper ? 9 : 3.7,
        upper ? 0.94 : height,
        16,
        11,
        false,
      );
    grid(d.cards, d.columns ?? Math.min(split && !upper ? 2 : 4, d.cards.length), (v, x, y, w, h, i) => {
      if (upper) {
        y = top + 1 + ((y - top) * (height - 1)) / height;
        h *= (height - 1) / height;
      } else if (split) {
        x = (right ? 4.5 : 0.5) + ((x - 0.5) * 5) / 9;
        w *= 5 / 9;
      }
      backgrounds.set(fields.length, { x, y, w, h });
      field('Value ' + i, v.value, x + 0.12, y + 0.04, w - 0.24, h * 0.44, 31, 14, true, v.color ?? '');
      if (v.trend)
        field(
          'Trend ' + i,
          [{ up: '↑', flat: '→', down: '↓' }[v.trend], v.trendValue].join(' '),
          x + 0.12,
          y + h * 0.48,
          w - 0.24,
          h * 0.19,
          14,
          10,
          true,
          v.color ?? '',
        );
      field('Metric ' + i, v.label, x + 0.12, y + h * 0.68, w - 0.24, h * 0.3, 15, 11, false);
    });
  } else if (s.type === 'team' && s.teamData) {
    const d = s.teamData;
    grid(d.members, d.columns ?? Math.min(4, d.members.length), (m, x, y, w, h, i) => {
      backgrounds.set(fields.length, { x, y, w, h });
      field('Name ' + i, m.name, x + 0.12, y + 0.04, w - 0.24, h * 0.32, 18, 11, true);
      field('Role ' + i, m.role, x + 0.12, y + h * 0.36, w - 0.24, h * 0.22, 14, 10, true, '');
      field('Bio ' + i, m.bio, x + 0.12, y + h * 0.6, w - 0.24, h * 0.37, 13, 10, false);
    });
  } else if (s.type === 'kanban' && s.kanbanData) {
    const columns = s.kanbanData.columns;
    const rows = Math.max(2, ...columns.map((c) => c.cards.length));
    grid(columns, columns.length, (v, x, y, w, h, i) => {
      field('Status ' + i, v.header, x, y, w, 0.5, 17, 12, true, v.color ?? '');
      const pitch = (h - 0.55) / rows;
      v.cards.forEach((c, j) =>
        field('Task ' + i + '-' + j, c, x, y + 0.53 + j * pitch, w, pitch - 0.05, 14, 10, false),
      );
    });
  } else throw Error('Missing or invalid data for ' + s.type);
  return { fields, backgrounds };
}

function fits(page: Frame, font: string) {
  const split = page.type === 'metric-cards' && page.layout && page.layout !== 'full';
  const top = (page.description && !split ? 2.03 : 1.56) + headerExtra(page.title, font);
  return cardLayout(page, top).fields.every((f) => {
    const task = f.name.startsWith('Task ');
    return (!task || f.h >= 0.21) && fit(f.text, font, task ? f.w - 0.2 : f.w, f.h, f.min, f.min, f.bold);
  });
}

// A Kanban continuation repeats every status. A task never changes column.
// The longest column contributes a task to every page, so no page is blank.
export function cardPages(s: Frame, font: string, expected: number) {
  const board = s.type === 'kanban' ? s.kanbanData?.columns : undefined;
  const metrics = s.type === 'metric-cards' ? s.metricCardsData : undefined;
  const team = s.type === 'team' ? s.teamData : undefined;
  const count = board?.length
    ? Math.max(1, ...board.map((c) => c.cards.length))
    : (metrics?.cards.length ?? team?.members.length ?? 0);
  // Bound the search before measuring. Even single-line cells need at
  // least 0.26 inches per task or a row tall enough for 10pt type.
  const capacity = board ? 11 : 24;
  const start = Math.max(Math.ceil(count / capacity), Math.min(count, expected), 1);
  for (let parts = start; parts <= Math.min(count, MAX_SLIDES); parts++) {
    const pages: Frame[] = [];
    for (let i = 0; i < parts; i++) {
      const take = <T>(items: T[]) =>
        items.slice(Math.ceil((i * items.length) / parts), Math.ceil(((i + 1) * items.length) / parts));
      const page = { ...s };
      if (board) page.kanbanData = { columns: board.map((c) => ({ ...c, cards: take(c.cards) })) };
      else if (metrics) page.metricCardsData = { ...metrics, cards: take(metrics.cards) };
      else if (team) page.teamData = { ...team, members: take(team.members) };
      const title = s.title + (parts > 1 ? '  (' + (i + 1) + '/' + parts + ')' : '');
      const data = page.teamData ?? page.metricCardsData;
      // Nine cards fit a 3-by-3 grid without an orphan on the last row.
      if (
        data &&
        data.columns === undefined &&
        (page.teamData?.members.length ?? page.metricCardsData?.cards.length) === 9 &&
        !(metrics && s.layout && !['full', 'split-top'].includes(s.layout))
      )
        data.columns = 3;
      if (!fits({ ...page, title }, font)) {
        if (board || !data || data.columns !== undefined) break;
        // A long name or KPI can need a wider card even at minimum font.
        const size = page.teamData?.members.length ?? page.metricCardsData!.cards.length;
        const side = metrics && s.layout && !['full', 'split-top'].includes(s.layout);
        let cols = Math.min(side ? 2 : 4, size);
        while (--cols > 0) {
          data.columns = cols;
          if (fits({ ...page, title }, font)) break;
        }
        if (!cols) break;
      }
      pages.push(page);
    }
    if (pages.length === parts) return pages;
  }
  throw new SlideProblem(
    count ? 'SLIDE_LAYOUT' : 'INVALID_INPUT',
    (s.sourceIndex ?? 0) + 1,
    s.type,
    count
      ? 'Shorten long card labels or reduce the number of columns. Keep all values and owners.'
      : 'Provide at least one item.',
  );
}
