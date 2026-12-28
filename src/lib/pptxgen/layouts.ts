import type Pptx from 'pptxgenjs';
import type { Frame } from './storyboard';
import type { SlideType } from '@/types/pptx-gen';
import { deckColors, mix, normalizeAccent } from './palette';

type Text = (
  str: string,
  x: number,
  y: number,
  w: number,
  h: number,
  size: number,
  min: number,
  color: string,
  bold: boolean,
  name: string,
  target?: number,
) => void;
type Palette = ReturnType<typeof deckColors>;
export const layouts: SlideType[] = [
  'title',
  'closing',
  'content',
  'chart',
  'table',
  'timeline',
  'process',
  'swimlane',
  'stats',
  'icon-grid',
  'comparison',
  'two-column',
  'agenda',
  'metric-cards',
  'swot',
  'before-after',
  'funnel',
  'pyramid',
  'radial-progress',
  'kanban',
  'quote',
  'team',
  'geo',
  'image',
  'comparison-matrix',
];

// Use the same measured text writer, headline and body boundaries as diagrams.
export function renderBody(
  deck: Pptx,
  page: Pptx.Slide,
  s: Frame,
  top: number,
  pal: Palette,
  text: Text,
) {
  const { ink, accent, muted, tint, background, soft, band, onBand } = pal;
  const height = 5 - top;
  const color = (raw?: string) => (raw && /^#?[0-9a-f]{6}$/i.test(raw) ? raw.replace('#', '') : accent);
  const surface = (raw?: string) => soft ? (raw ? mix(background, color(raw), 0.15) : band) : color(raw);
  const foreground = (raw?: string) => soft ? normalizeAccent(color(raw), false).accent : color(raw);
  function rect(x: number, y: number, w: number, h: number, c: string) {
    page.addShape(deck.ShapeType.rect, { x, y, w, h, fill: { color: c }, line: { transparency: 100 } });
  }
  function grid<T>(
    items: T[] | undefined,
    cols: number,
    draw: (v: T, x: number, y: number, w: number, h: number, i: number) => void,
  ) {
    if (!items?.length || !Number.isInteger(cols) || cols < 1 || cols > 6)
      throw Error('Missing or invalid data for ' + s.type);
    const pitch = 9.24 / cols,
      row = height / Math.ceil(items.length / cols);
    items.forEach((v, i) =>
      draw(v, 0.5 + (i % cols) * pitch, top + Math.floor(i / cols) * row, pitch - 0.24, row - 0.06, i),
    );
  }
  switch (s.type) {
    case 'comparison':
    case 'two-column':
    case 'before-after': {
      const panels = s.beforeAfterData;
      const sides =
        s.type === 'before-after'
          ? [panels?.left, panels?.right]
          : [s.leftContent, s.rightContent].map((str) => {
              const lines = str
                ?.trim()
                .split(/\r?\n/)
                .map((v) => v.replace(/^[-*]\s+/, ''));
              return lines?.length
                ? {
                    label: lines.length > 1 ? lines.shift()! : '',
                    content: lines.join('\n'),
                    color: undefined,
                  }
                : undefined;
            });
      grid(sides, 2, (p, x, y, w, h, i) => {
        if (!p?.content) throw Error('Missing comparison column ' + (i + 1));
        const c = foreground(p.color);
        if (s.type !== 'two-column') rect(x, y, w, h, tint);
        const offset = p.label?.trim() ? 0.68 : 0.08;
        text(p.label, x + 0.14, y + 0.04, w - 0.28, 0.57, 17, 12, c, true, 'Column ' + (i + 1));
        text(
          p.content,
          x + 0.14,
          y + offset,
          w - 0.28,
          h - offset - 0.08,
          15,
          11,
          ink,
          false,
          'Column detail ' + (i + 1),
        );
      });
      break;
    }
    case 'agenda': {
      const data = s.agendaData;
      grid(data?.items, s.agendaColumns ?? 1, (item, x, y, w, h, i) => {
        const numbered = data?.numbered !== false;
        if (numbered) text(String(item.number ?? i + 1), x, y, 0.48, h, 18, 11, accent, true, 'Index ' + i);
        const dx = numbered ? 0.56 : 0;
        const th = item.description ? h * 0.56 : h;
        text(item.title, x + dx, y, w - dx, th, 17, 12, ink, true, 'Topic ' + i, item.slide);
        text(item.description || '', x + dx, y + th, w - dx, h - th, 13, 10, muted, false, 'Summary ' + i);
      });
      break;
    }
    case 'quote': {
      const q = s.quoteData;
      if (!q?.quote) throw Error('Missing quote');
      text(q.quote, 0.78, top, 8.44, height - 0.68, 26, 14, ink, true, 'Quotation');
      text(
        [q.attribution, q.role].filter(Boolean).join(', '),
        0.8,
        4.35,
        8.4,
        0.6,
        16,
        11,
        accent,
        false,
        'Attribution',
      );
      break;
    }
    case 'swot': {
      const d = s.swotData;
      grid(['strengths', 'weaknesses', 'opportunities', 'threats'] as const, 2, (key, x, y, w, h) => {
        if (!d?.[key]) throw Error('Missing ' + key);
        rect(x, y, w, h, tint);
        text(
          key[0].toUpperCase() + key.slice(1),
          x + 0.12,
          y + 0.03,
          w - 0.24,
          0.38,
          16,
          12,
          accent,
          true,
          key,
        );
        text(d[key].join('\n'), x + 0.12, y + 0.43, w - 0.24, h - 0.48, 14, 10, ink, false, key + ' details');
      });
      break;
    }
    case 'metric-cards': {
      const d = s.metricCardsData;
      const split = s.layout && s.layout !== 'full',
        upper = s.layout === 'split-top',
        right = s.layout === 'split-right';
      if (split)
        text(
          s.description || s.content || '',
          upper || right ? 0.5 : 5.8,
          top,
          upper ? 9 : 3.7,
          upper ? 0.94 : height,
          16,
          11,
          ink,
          false,
          'Context',
        );
      grid(
        d?.cards,
        d?.columns ?? Math.min(split && !upper ? 2 : 4, d?.cards.length || 1),
        (v, x, y, w, h, i) => {
          if (split && upper) {
            y = top + 1 + ((y - top) * (height - 1)) / height;
            h *= (height - 1) / height;
          } else if (split) {
            x = (right ? 4.5 : 0.5) + ((x - 0.5) * 5) / 9;
            w *= 5 / 9;
          }
          const c = foreground(v.color);
          rect(x, y, w, h, tint);
          text(v.value, x + 0.12, y + 0.04, w - 0.24, h * 0.44, 31, 14, c, true, 'Value ' + i);
          if (v.trend)
            text(
              [{ up: '↑', flat: '→', down: '↓' }[v.trend], v.trendValue].join(' '),
              x + 0.12,
              y + h * 0.48,
              w - 0.24,
              h * 0.19,
              14,
              10,
              c,
              true,
              'Trend ' + i,
            );
          text(v.label, x + 0.12, y + h * 0.68, w - 0.24, h * 0.3, 15, 11, ink, false, 'Metric ' + i);
        },
      );
      break;
    }
    case 'team': {
      const d = s.teamData;
      grid(d?.members, d?.columns ?? Math.min(4, d?.members.length || 1), (m, x, y, w, h, i) => {
        rect(x, y, w, h, tint);
        text(m.name, x + 0.12, y + 0.04, w - 0.24, h * 0.32, 18, 11, ink, true, 'Name ' + i);
        text(m.role, x + 0.12, y + h * 0.36, w - 0.24, h * 0.22, 14, 10, accent, true, 'Role ' + i);
        text(m.bio || '', x + 0.12, y + h * 0.6, w - 0.24, h * 0.37, 13, 10, muted, false, 'Bio ' + i);
      });
      break;
    }
    case 'kanban': {
      const columns = s.kanbanData?.columns;
      const rows = Math.max(2, ...(columns ?? []).map(c=>c.cards.length));
      grid(columns, columns?.length ?? 1, (v, x, y, w, h, i) => {
        text(v.header, x, y, w, 0.5, 17, 12, foreground(v.color), true, 'Status ' + i);
        const pitch = (h - 0.55) / rows;
        if (pitch < 0.26) throw Error('Kanban needs more room.');
        v.cards.forEach((c, j) => {
          const cy = y + 0.53 + j * pitch;
          text(c, x, cy, w, pitch - 0.05, 14, 10, ink, false, 'Task ' + i + '-' + j);
        });
      });
      break;
    }
    case 'funnel': {
      const d = s.funnelData;
      const stages = d?.stages ?? [];
      const max = Math.max(...stages.map((v) => v.value));
      if (!d || max <= 0 || stages.some((v) => !Number.isFinite(v.value) || v.value < 0))
        throw Error('Invalid funnel values.');
      grid(stages, 1, (v, x, y, w, h, i) => {
        const width = 3.8 + (3 * v.value) / max;
        const left = x + (6.8 - width) / 2;
        rect(left, y, width, h, surface(v.color));
        text(
          v.label + '  ' + (d.valuePrefix || '') + v.value.toLocaleString('en-US') + (d.valueSuffix || ''),
          left + 0.13,
          y,
          width - 0.26,
          h,
          15,
          11,
          onBand,
          true,
          'Stage ' + i,
        );
        const base = d.showPercentages && i ? stages[i - 1].value : stages[0].value;
        text(
          base
            ? ((100 * v.value) / base).toFixed(1) +
                '%' +
                (i && d.showPercentages ? ' of prior' : ' of initial')
            : 'Undefined',
          x + 7,
          y,
          2,
          h,
          13,
          10,
          ink,
          false,
          'Share ' + i,
        );
      });
      break;
    }
    case 'pyramid': {
      const d = s.pyramidData;
      const levels = d?.orientation === 'bottom-up' ? [...d.levels].reverse() : d?.levels;
      grid(levels, 1, (v, x, y, w, h, i) => {
        const width = 8.6 - (5.4 * i) / levels!.length;
        const left = (10 - width) / 2;
        const th = v.description ? h * 0.57 : h;
        rect(left, y, width, th, surface(v.color));
        text(v.label, left + 0.12, y, width - 0.24, th, 15, 10, onBand, true, 'Level ' + i);
        text(v.description || '', left, y + th, width, h - th, 12, 10, muted, false, 'Level detail ' + i);
      });
      break;
    }
    case 'radial-progress': {
      const items = s.radialProgressData?.items;
      grid(items, Math.min(items?.length ?? 1, 4), (v, x, y, w, h, i) => {
        if (v.value < 0 || v.value > 100 || !Number.isFinite(v.value))
          throw Error('Invalid progress percentage.');
        const size = Math.min(1.9, w, h - 0.55);
        if (size < 0.75) throw Error('Progress chart needs more room.');
        page.addChart(
          deck.ChartType.doughnut,
          [{ name: v.label, labels: ['Done', 'Remaining'], values: [v.value, 100 - v.value] }],
          {
            x: x + (w - size) / 2,
            y,
            w: size,
            h: size,
            showLegend: false,
            showTitle: false,
            showValue: false,
            showPercent: false,
            chartColors: [soft && !v.color ? pal.series[0] : color(v.color), tint],
            holeSize: 70,
          },
        );
        text(v.label + '  ' + v.value + '%', x, y + size, w, h - size, 15, 10, ink, true, 'Progress ' + i);
      });
      break;
    }
    case 'geo': {
      // Geographic coordinates on a plate carrée grid. A keyed list avoids label collisions at adjacent sites.
      const markers = s.geoData?.markers;
      rect(0.5, top, 5, height, tint);
      grid(markers, 1, (m, x, y, w, h, i) => {
        if (!(Math.abs(m.lat) <= 90 && Math.abs(m.lng) <= 180))
          throw Error('Invalid geographic coordinates.');
        const size = m.size === 'large' ? 0.3 : m.size === 'small' ? 0.22 : 0.26;
        const cx = 0.73 + ((m.lng + 180) / 360) * 4.54,
          cy = top + 0.18 + ((90 - m.lat) / 180) * (height - 0.36);
        page.addShape(deck.ShapeType.ellipse, {
          x: cx - size / 2,
          y: cy - size / 2,
          w: size,
          h: size,
          fill: { color: accent },
          line: { transparency: 100 },
        });
        text(String(i + 1), cx - 0.06, cy - 0.1, 0.19, 0.2, 10, 9, background, true, 'Map index ' + i);
        text(i + 1 + '  ' + m.label, 5.75, y, 3.75, h, 16, 10, ink, true, 'Location ' + i);
      });
      break;
    }
    default:
      throw Error('Unsupported slide layout ' + s.type);
  }
}
