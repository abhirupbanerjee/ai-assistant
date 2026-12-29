import type { Diagram } from './diagram';
import type { ProcessSlideData } from '@/types/pptx-gen';
import { fit } from './measure';

// Fold long, branching processes into reading order. Repeat a junction by
// its exact name at the start of each continuation, never a detached arrow.
// Each edge still has two editable endpoints and its own branch label.
export function decisionPaths(flow: ProcessSlideData, font: string, top: number): Diagram | undefined {
  const { steps, edges } = flow;
  if (
    !edges?.length ||
    edges.length > 24 ||
    flow.lanes ||
    flow.showNumbers !== false ||
    steps.some(
      (s) =>
        s.description || s.icon || s.lane || !edges.some((e) => e.from === s.number || e.to === s.number),
    ) ||
    new Set(steps.map((s) => s.title)).size !== steps.length
  )
    return;
  const nodes = new Map(steps.map((s) => [s.number, s]));
  const maxWidth = 9;
  for (const size of [14, 13, 12, 11, 10]) {
    const labelSize = Math.max(10, size - 1);
    const line = (labelSize * 1.24) / 72;
    const height = (size * 2.48) / 72 + 0.04;
    const pitch = Math.max(height, 2 * (line + 0.025)) + 0.055;
    const rows = Math.floor((5 - top) / pitch);
    if (!rows) continue;
    function width(text: string, pt: number, h: number) {
      let lo = 0.3,
        hi = maxWidth;
      for (let k = 0; k < 10; k++) {
        const mid = (lo + hi) / 2;
        if (fit(text, font, mid, h, pt, pt, true)) hi = mid;
        else lo = mid;
      }
      return hi + 0.12;
    }
    const widths = new Map(steps.map((s) => [s.number, width(s.title, size, height - 0.025)]));
    const gaps = edges.map((e) => (e.label ? Math.max(0.53, width(e.label, labelSize, line + 0.001)) : 0.38));
    // Balance the rows without reordering outcomes. Prefer breaks between
    // branches over splitting a continuous sequence at a random step.
    const cost = [0],
      breaks = [0],
      lengths = [0];
    for (let end = 1; end <= edges.length; end++) {
      cost[end] = Infinity;
      let length = 0;
      for (let i = end - 1; i >= 0; i--) {
        const { from, to } = edges[i];
        const joins = i + 1 < end && edges[i + 1].from === to;
        length += widths.get(from)! + gaps[i] + (joins ? 0 : widths.get(to)! + (i + 1 < end ? 0.32 : 0));
        if (length > maxWidth) break;
        const score = cost[i] + 1000 + (maxWidth - length) ** 2 + (i && edges[i - 1].to === from ? 6 : 0);
        if (score < cost[end]) {
          cost[end] = score;
          breaks[end] = i;
          lengths[end] = length;
        }
      }
    }
    if (!Number.isFinite(cost[edges.length])) continue;
    const ends = [];
    for (let end = edges.length; end; end = breaks[end]) ends.unshift(end);
    if (ends.length > rows) continue;
    const diagram: Diagram = { font, bodyTop: top, parts: [], wires: [], groups: new Map() };
    ends.forEach((end, r) => {
      const start = breaks[end];
      const y = top + ((5 - top) * (r + 0.5)) / ends.length;
      const count = edges.slice(start, end).filter((e, k) => !k || edges[start + k - 1].to !== e.from).length;
      const extra = (maxWidth - lengths[end]) / (end - start + count);
      let x = 0.5;
      function node(id: number) {
        const step = nodes.get(id)!;
        const n = diagram.groups.size + 1;
        const group = 'Step ' + n;
        const box = { x, y: y - height / 2, w: widths.get(id)! + extra, h: height };
        const choice = step.kind === 'decision';
        diagram.groups.set(group, box);
        diagram.parts.push({
          ...box,
          group,
          name: group + ' body',
          kind: 'rect',
          outline: true,
          color: choice ? 'accent' : step.kind === 'end' ? 'tint' : 'background',
        });
        const label = fit(step.title, font, box.w - 0.1, height - 0.025, size, size, true)!;
        diagram.parts.push({
          ...box,
          x: x + 0.05,
          w: box.w - 0.1,
          group,
          name: group + ' title',
          kind: 'text',
          text: label.text,
          size,
          bold: true,
          center: true,
          color: choice ? 'background' : 'ink',
        });
        x += box.w;
        return n;
      }
      let from = 0;
      for (let i = start; i < end; i++) {
        const e = edges[i];
        if (i === start || edges[i - 1].to !== e.from) {
          if (i !== start) x += 0.32;
          from = node(e.from);
        }
        const a = x;
        x += gaps[i];
        const b = x,
          to = node(e.to);
        const name = 'Edge ' + from + ' to ' + to;
        const labelBox = e.label ? { x: a, y: y - line - 0.024, w: b - a, h: line + 0.001 } : undefined;
        if (labelBox)
          diagram.parts.push({
            ...labelBox,
            name: name + ' label',
            kind: 'text',
            size: labelSize,
            text: e.label,
            bold: true,
            center: true,
            color: 'accent',
          });
        diagram.wires.push({
          name,
          from,
          to,
          label: e.label,
          labelBox,
          start: 3,
          end: 1,
          points: [
            { x: a, y },
            { x: b, y },
          ],
        });
        from = to;
      }
    });
    return diagram;
  }
}
