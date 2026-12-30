import type Pptx from 'pptxgenjs';
import type { Frame } from '../pptxgen/storyboard';
import { fit } from '../pptxgen/measure';
import { geometry } from '../pptxgen/symbols';
import { icons } from '../pptxgen/icons';
import { gap, ratio, isDeliveryPhase, type Design } from './catalog';
import type { deckColors } from '../pptxgen/palette';

type Colors = ReturnType<typeof deckColors>;
type Field = {
  text: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pt: number;
  color: string;
  bold: boolean;
};
type Rule = { x: number; y: number; w: number; h: number; color: string };
type SymbolPlacement = { key: keyof typeof icons; x: number; y: number; size: number; color: string };
export type Geometry = { fields: Field[]; rules: Rule[]; symbols: SymbolPlacement[] };

// Calculate every text run before committing any shapes. If a region cannot
// fit at its minimum type size, use the original, paginated native layout.
export function measureBody(s: Frame, d: Design, font: string, top: number, c: Colors): Geometry | undefined {
  const fields: Field[] = [],
    rules: Rule[] = [],
    symbols: SymbolPlacement[] = [];
  const { accent, ink, muted, tint } = c;
  const gutter = gap(d),
    height = 5 - top;
  let fits = true;
  function field(
    name: string,
    value: string | undefined,
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    min: number,
    color = ink,
    bold = false,
  ) {
    if (!value) return;
    const f = fit(value, font, w, h, size, min, bold);
    if (!f || w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > 9.51 || y + h > 5.01) {
      fits = false;
      return;
    }
    fields.push({ name, text: f.text, x, y, w, h, pt: f.size, color, bold });
  }
  function line(x: number, y: number, w: number, h = 0.014, color = accent) {
    rules.push({ x, y, w, h, color });
  }
  if (s.type === 'title') {
    const body = [s.description, s.content].filter(Boolean).join('\n');
    if (d.recipe === 'split' && body) {
      const cut = 9 * ratio(d);
      field('Headline', s.title, 0.5, 1, cut - 0.15, 3.6, 36, 23, ink, true);
      line(0.5 + cut, 1.25, 0.024, 3);
      field('Opening argument', body, 0.8 + cut, 1, 8.7 - cut, 3.6, 20, 14, muted);
    } else {
      const y = d.recipe === 'ledger' ? 0.94 : 1.55;
      field('Headline', s.title, 0.5, y, 9, 1.55, 42, 23, ink, true);
      line(0.5, y + 1.68, d.recipe === 'ledger' ? 9 : 1.25, 0.038);
      field('Opening argument', body, 0.5, y + 1.84, 9, 5 - y - 1.84, 19, 14, muted);
    }
  } else if (s.type === 'content' && s.content && !s.icon) {
    const parts = s.content.split(/\n+/).filter(Boolean);
    if ((d.baseId ?? d.id) === 'key-personnel-cv' && parts.length === 8) {
      const w = 3.55;
      line(0.5, top, w, height, tint);
      field('Name', parts[0], 0.7, top + 0.1, w - 0.4, 0.67, 26, 18, ink, true);
      field('Role and experience', parts[1], 0.7, top + 0.82, w - 0.4, 0.77, 16, 12, accent, true);
      field('Qualification', parts[2], 0.7, top + 1.65, w - 0.4, 0.63, 14, 11);
      field('Availability', parts[3], 0.7, top + 2.34, w - 0.4, height - 2.41, 14, 11);
      for (let i = 0; i < 2; i++) {
        const y = top + (i * height) / 2;
        field('Assignment ' + i, parts[4 + 2 * i], 4.4, y, 5.1, 0.53, 18, 13, accent, true);
        line(4.4, y + 0.55, 5.1, 0.012, c.outline);
        field('Responsibility ' + i, parts[5 + 2 * i], 4.4, y + 0.6, 5.1, height / 2 - 0.67, 16, 12);
      }
    } else if (d.recipe === 'statement' && parts.length === 3) {
      const pitch = height / 3;
      field('Body', parts[0], 0.5, top, 9, pitch, 25, 16, ink, true);
      field('Body detail', parts[1], 0.5, top + pitch, 9, pitch, 21, 14, muted);
      field('Decision', parts[2], 0.5, top + 2 * pitch, 9, pitch, 21, 14, accent, true);
    } else if (d.recipe === 'brief' && parts.length > 1) {
      const w = 9 * ratio(d) - gutter;
      field('Body', parts[0], 0.5, top, w, height, 25, 16, accent, true);
      line(0.5 + w + gutter, top + 0.14, 0.014, height - 0.28);
      field(
        'Body detail',
        parts.slice(1).join('\n'),
        0.5 + w + 2 * gutter,
        top,
        9 - w - 2 * gutter,
        height,
        17,
        13,
      );
    } else if (d.recipe === 'numbered' && parts.length > 1) {
      const pitch = height / parts.length;
      parts.forEach((t, i) => {
        const y = top + i * pitch;
        field('Index ' + i, String(i + 1).padStart(2, '0'), 0.5, y, 0.65, pitch - 0.05, 21, 13, accent, true);
        field('Body ' + i, t, 1.35, y, 8.15, pitch - 0.05, 17, 13);
        if (i) line(0.5, y - 0.02, 9, 0.01, c.outline);
      });
    } else {
      field('Body', s.content, 0.5, top, 9, height, 24, 14, ink, d.recipe === 'statement');
    }
  } else if ((d.baseId ?? d.id) === 'delivery-phase' && d.recipe === 'services' && isDeliveryPhase(s)) {
    const items = s.iconGridData!.items;
    const upper = height * 0.23,
      lower = height * 0.26;
    const mid = top + upper,
      bottom = 5 - lower;
    const divide = 0.5 + 9 * ratio(d);
    function label(i: number, x: number, y: number, w: number, h: number) {
      const { icon, title } = items[i];
      const hasIcon = Object.hasOwn(icons, icon);
      if (hasIcon)
        symbols.push({ key: icon as keyof typeof icons, x, y: y + h / 2 - 0.15, size: 0.3, color: accent });
      const inset = hasIcon ? 0.42 : 0;
      field('Phase label ' + i, title, x + inset, y, w - inset, h, 15, 12, accent, true);
    }
    label(0, 0.5, top, 1.85, upper);
    field('Phase objective', items[0].desc, 2.45, top, 7.05, upper - 0.02, 16, 12, ink, true);
    line(0.5, mid, 9, 0.013, c.outline);
    const inset = 0.13 + gutter / 2;
    line(divide, mid + 0.13, 0.012, bottom - mid - 0.26, c.outline);
    for (const i of [1, 2]) {
      const x = i === 1 ? 0.5 : divide + inset;
      const w = (i === 1 ? divide - inset : 9.5) - x;
      label(i, x, mid + 0.05, w, 0.43);
      field(
        i === 1 ? 'Phase activities' : 'Phase deliverables',
        items[i].desc,
        x,
        mid + 0.49,
        w,
        bottom - mid - 0.56,
        15,
        11,
      );
    }
    line(0.5, bottom, 9, 0.018, accent);
    label(3, 0.5, bottom, 1.85, lower);
    field('Phase outcomes', items[3].desc, 2.45, bottom + 0.02, 7.05, lower - 0.02, 15, 12, ink);
  } else if (s.type === 'stats' && s.stats?.length) {
    const stats = s.stats;
    stats.forEach((item, i) => {
      if (d.recipe === 'scoreboard') {
        const pitch = height / stats.length,
          y = top + i * pitch;
        field('Measure', item.label, 0.5, y, 3.1, pitch - 0.04, 17, 12, ink, true);
        field('Value', item.value, 3.75, y, 2.4, pitch - 0.04, 24, 16, accent, true);
        field('Caption', item.caption, 6.3, y, 3.2, pitch - 0.04, 14, 11, muted);
        if (i) line(0.5, y - 0.02, 9, 0.01, c.outline);
      } else {
        const lead = d.recipe === 'leader' && stats.length > 1;
        const first = lead ? 9 * ratio(d) : 9 / stats.length;
        const step = (9 - first) / Math.max(1, stats.length - 1);
        const x = 0.5 + (i ? first + step * (i - 1) : 0),
          w = (i ? step : first) - gutter;
        field('Value', item.value, x, top + 0.15, w, height * 0.41, lead && !i ? 52 : 35, 20, accent, true);
        line(x, top + height * 0.49, w, 0.017, c.outline);
        field('Measure', item.label, x, top + height * 0.5, w, height * 0.22, 16, 12, ink, true);
        field('Caption', item.caption, x, top + height * 0.73, w, height * 0.27, 13, 11, muted);
      }
    });
  } else if (s.type === 'comparison' || s.type === 'two-column' || s.type === 'before-after') {
    const pair = s.beforeAfterData;
    if (pair?.left.color || pair?.right.color) return;
    const sides = pair
      ? [pair.left, pair.right]
      : [s.leftContent, s.rightContent].map((raw) => {
          const lines = (raw || '').trim().split('\n');
          return { label: lines.length > 1 ? lines.shift() : '', content: lines.join('\n') };
        });
    sides.forEach(({ label, content }, i) => {
      const w = (9 - gutter) * ratio(d);
      if (d.recipe === 'rows') {
        const h = (height - gutter) / 2,
          y = top + i * (h + gutter);
        if (i) line(0.5, y - gutter / 2, 9, 0.015, c.outline);
        field('Column ' + (i + 1), label, 0.5, y, 2.6, h, 18, 12, accent, true);
        field('Column detail ' + (i + 1), content, 3.3, y, 6.2, h, 16, 11);
      } else {
        const x = i ? 0.5 + w + gutter : 0.5,
          width = i ? 9 - w - gutter : w;
        if (i && d.recipe === 'contrast') line(x, top, width, height, tint);
        const inset = d.recipe === 'contrast' ? 0.15 : 0;
        field('Column ' + (i + 1), label, x + inset, top, width - 2 * inset, 0.73, 18, 12, ink, true);
        if (label) line(x + inset, top + 0.76, width - 2 * inset);
        field(
          'Column detail ' + (i + 1),
          content,
          x + inset,
          top + (label ? 0.82 : 0),
          width - 2 * inset,
          height - (label ? 0.82 : 0),
          16,
          11,
        );
      }
    });
  } else return;
  return fits && fields.length ? { fields, rules, symbols } : undefined;
}
export function drawBody(page: Pptx.Slide, g: Geometry, font: string) {
  for (const { color, ...box } of g.rules)
    page.addShape('rect', { ...box, fill: { color }, line: { transparency: 100 } });
  for (const [i, { key, x, y, size, color }] of g.symbols.entries())
    page.addShape('custGeom' as Pptx.ShapeType, {
      objectName: 'Phase symbol ' + i,
      x,
      y,
      w: size,
      h: size,
      points: geometry(key, size),
      line: { color, width: 1.25 },
      fill: { color, transparency: 100 },
    });
  for (const { name, text, pt, ...box } of g.fields)
    page.addText(text, {
      ...box,
      fontFace: font,
      fontSize: pt,
      margin: 0,
      valign: 'middle',
      paraSpaceBefore: 0,
      paraSpaceAfter: 0,
      wrap: false,
      objectName: name,
    });
}
