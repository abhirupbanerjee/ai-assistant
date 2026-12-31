import { fit, lines } from './measure';
import type { Box } from './routing';
import type { Diagram } from './diagram';

export const flowRoles = [
  'component',
  'task',
  'decision',
  'fork',
  'join',
  'start',
  'end',
  'input',
  'output',
  'database',
  'document',
] as const;
type Role = (typeof flowRoles)[number];

// The group owns the four connection sites. Only change the body inside
// that group, keeping the complete label inside the preset's safe rectangle.
const presets = {
  decision: ['diamond', 0.55, 0.41],
  start: ['flowChartTerminator', 0.75, 0.68],
  end: ['flowChartTerminator', 0.75, 0.68],
  input: ['parallelogram', 0.67, 0.77],
  output: ['parallelogram', 0.67, 0.77],
  database: ['can', 0.84, 0.52],
  document: ['flowChartDocument', 0.84, 0.59],
} as const;
export type FlowShape = (typeof presets)[keyof typeof presets][0];

export function flowBody(
  role: Role | undefined,
  b: Box,
  label: string,
  font: string,
  min: number,
  numbered = false,
) {
  if (!role || !Object.hasOwn(presets, role)) return;
  const [kind, width, height] = presets[role as keyof typeof presets];
  const w = b.w * width;
  const h = b.h * height;
  const x = b.x + (b.w - w) / 2;
  const y =
    b.y + (b.h - h) / 2 + (kind === 'can' ? 0.065 * b.h : kind === 'flowChartDocument' ? -0.095 * b.h : 0);
  if (!fit(label, font, w - (numbered ? 0.3 : 0), h, min, min, true)) return;
  return { kind, text: { x, y, w, h } };
}

// Advisory only. Ignore swimlane backgrounds, number gutters, icons, detail
// and nonrectangular shapes, which legitimately need more room around text.
export function spacingConcerns(d: Diagram) {
  const gaps: string[] = [];
  const steps = [...d.groups].filter(([id]) => /^Step \d+$/.test(id));
  let sparse = 0;
  for (const [id, b] of steps) {
    const parts = d.parts.filter((p) => p.group === id);
    if (
      !parts.some((p) => p.kind === 'rect') ||
      parts.some((p) => p.kind === 'icon' || p.name.includes(' detail'))
    )
      continue;
    const title = parts.find((p) => p.kind === 'text' && p.name.includes(' title'));
    if (!title?.text || !title.size) continue;
    const count = lines(title.text, d.font, title.size, title.w, true)?.length;
    if (count && b.h > 1.05 && (count * title.size * 1.24) / 72 < b.h * 0.24) sparse++;
  }
  if (sparse >= 2 && sparse >= steps.length / 2)
    gaps.push('Reduce excess space around short diagram labels.');
  if (steps.length >= 3 && !d.parts.some((p) => p.name.startsWith('Lane '))) {
    const boxes = steps.map(([, b]) => b);
    for (const [axis, size] of [
      ['x', 'w'],
      ['y', 'h'],
    ] as const) {
      const other = axis === 'x' ? 'y' : 'x';
      if (boxes.some((b) => Math.abs(b[other] - boxes[0][other]) > 0.04)) continue;
      boxes.sort((a, b) => a[axis] - b[axis]);
      const spaces = boxes.slice(1).map((b, i) => b[axis] - boxes[i][axis] - boxes[i][size]);
      if (Math.max(...spaces) > Math.max(1.1, 3 * Math.min(...spaces)))
        gaps.push('Balance the gaps between adjacent steps while allowing space for labels.');
    }
  }
  return gaps;
}
