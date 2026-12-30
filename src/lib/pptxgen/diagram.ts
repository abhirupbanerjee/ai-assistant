import { ganttDiagram, orderedRows } from './gantt';
import { decisionPaths } from './decision-paths';
import { flowBody, flowRoles, type FlowShape } from './flow-shapes';
import { workflowLayout } from '../diagram-gen/workflow';
import { concept } from './symbols';
import { icons } from './icons';
import { z } from 'zod';
import type { SlideDefinition, ProcessSlideData, ProcessStep, ProcessEdge } from '@/types/pptx-gen';
import type { Frame } from './storyboard';
import { fit, headerExtra } from './measure';
import { route, type Wire, type Box } from './routing';

const label = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((v) => !/__preview=|https?:\/\/preview--/i.test(v), 'Private preview address');
const optionalText = label.or(z.literal('')).optional();
const number = z.number().int().positive().safe();
const orientation = z.enum(['horizontal', 'vertical']).default('horizontal');
const events = z.object({
  orientation,
  gantt: z.object({
    unit: z.enum(['week', 'month']),
    periods: z.number().int().min(1).max(26),
    startMonth: z.number().int().min(1).max(12).optional(),
  }).strict().refine(g => g.unit === 'week' || g.periods <= 12, 'Use at most 12 monthly columns.').optional(),
  events: z
    .array(z.object({ phase: label.optional(), date: label, title: label, description: optionalText, kind: z.enum(['work','meeting','delivery','milestone']).optional() }))
    .min(1)
    .max(200),
});
const flow = z
  .object({
    orientation,
    showArrows: z.boolean().default(true),
    showNumbers: z.boolean().default(true),
    lanes: z.array(label).min(1).max(6).optional(),
    steps: z
      .array(
        z
          .object({
            number,
            title: label,
            description: optionalText,
            icon: z.enum(Object.keys(icons) as [keyof typeof icons, ...(keyof typeof icons)[]]).optional(),
            lane: label.optional(),
            kind: z.enum(flowRoles).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
    edges: z
      .array(z.object({ from: number, to: number, label: optionalText }).strict())
      .max(24)
      .optional(),
  })
  .strict();

export type Part = Box & {
  name: string;
  group?: string;
  kind: 'text' | 'rect' | 'ellipse' | FlowShape | 'icon';
  text?: string;
  size?: number;
  bold?: boolean;
  color: 'accent' | 'ink' | 'background' | 'muted' | 'tint';
  center?: boolean;
  outline?: boolean;
  flowStyle?: { role:string; fill:string; border:string; dashed:boolean };
};
export type Diagram = { bodyTop?: number; font: string; parts: Part[]; wires: Wire[]; groups: Map<string, Box> };
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
function linear(steps: ProcessStep[]): ProcessEdge[] {
  return steps.slice(1).map((s, i) => ({ from: steps[i].number, to: s.number }));
}
function validateGraph(d: ProcessSlideData) {
  const { steps, lanes, edges } = d;
  if (lanes && steps.length > 24) throw Error('Split large swimlanes into smaller workflows.');
  const ids = new Set(steps.map((s) => s.number));
  if (ids.size !== steps.length) throw Error('Each workflow step needs a unique number.');
  if (lanes && (new Set(lanes).size !== lanes.length || lanes.some((l) => !steps.some((s) => s.lane === l))))
    throw Error('Use distinct lane names and assign at least one step to every lane.');
  if (steps.some((s) => (lanes ? !s.lane || !lanes.includes(s.lane) : !!s.lane)))
    throw Error('Each step must belong to a declared lane.');
  if (edges && d.showArrows === false) throw Error('Explicit workflow edges require visible arrows.');
  if (edges && new Set(edges.map((e) => e.from + ':' + e.to)).size !== edges.length)
    throw Error('Duplicate workflow edge.');
  if (edges?.some((e) => e.from === e.to || !ids.has(e.from) || !ids.has(e.to)))
    throw Error('Invalid workflow endpoint. Route returns to a distinct step.');
  for (const s of steps) {
    const outgoing = edges?.filter((e) => e.from === s.number) ?? [];
    const choice =
      s.kind === 'decision' ||
      (!s.kind &&
        outgoing.length === 1 &&
        /^(?:approved|rejected|yes|no|revise|return|declined)$/i.test(outgoing[0].label ?? '')) ||
      /\b(?:approve or (?:return|reject)|accept or reject|yes or no)\b/i.test(
        s.title + ' ' + (s.description ?? ''),
      );
    if ((choice || s.kind === 'fork') && outgoing.length < 2)
      throw Error('Missing branches at step ' + s.number + '. Supply every outcome as an edge.');
    if (
      (choice || (outgoing.length > 1 && s.kind !== 'fork')) &&
      new Set(outgoing.map((e) => e.label?.toLowerCase()).filter(Boolean)).size !== outgoing.length
    )
      throw Error('Give each decision branch a distinct label at step ' + s.number + '.');
    if (s.kind === 'join' && (edges?.filter((e) => e.to === s.number).length ?? 0) < 2)
      throw Error('Missing incoming branches at join ' + s.number);
  }
  if (edges) {
    const seen = new Set([steps[0].number]);
    for (let i = 0; i < steps.length; i++) for (const e of edges) if (seen.has(e.from)) seen.add(e.to);
    if (seen.size !== steps.length)
      throw Error('Missing branch. Every step must be reachable from the first step.');
  }
}

// Numbered steps are supplied in reading order. Backward edges are returns,
// so they cannot advance the rank. Independent branches can share a rank.
function ranks(d: ProcessSlideData, edges: ProcessEdge[]) {
  const result = new Map<number, number>(),
    slots = new Map<number, Set<string>>();
  for (const s of d.steps) {
    const prior = edges.filter((e) => e.to === s.number && result.has(e.from));
    let rank = Math.max(0, ...prior.map((e) => result.get(e.from)! + 1));
    while (s.lane && slots.get(rank)?.has(s.lane)) rank++;
    result.set(s.number, rank);
    if (!slots.has(rank)) slots.set(rank, new Set());
    slots.get(rank)!.add(s.lane ?? String(s.number));
  }
  return result;
}

// The independent OOXML reviewer must reproduce the same measured
// layout from the authored workflow, including the expanded row heights.
export function layoutDiagram(s: SlideDefinition, font: string, bodyTop?: number): Diagram {
  if (s.mermaidMode === 'native' && s.mermaid && s.processData &&
      (s.processData.edges?.length ?? 0) > s.processData.steps.length) {
    const paths = decisionPaths(s.processData, font, bodyTop ?? ((s.description ? 2.03 : 1.56) + headerExtra(s.title,font)));
    if (paths) return paths;
  }
  try {
    return measureDiagram(s, font, false, bodyTop);
  } catch (error) {
    const flow = s.swimlaneData ?? s.processData;
    if (!(flow?.edges || flow?.lanes) ||
        !(error instanceof Error && /needs more room|No clear route/.test(error.message))) throw error;
    return measureDiagram(s, font, true, bodyTop);
  }
}

function measureDiagram(s: SlideDefinition, font: string, expand: boolean, bodyTop?: number): Diagram {
  const parts: Part[] = [],
    groups = new Map<string, Box>();
  const diagram: Diagram = { bodyTop, font, parts, groups, wires: [] };
  const top = bodyTop ?? ((s.description ? 2.03 : 1.56) + headerExtra(s.title, font)),
    height = 5 - top;
  const add = (
    name: string,
    b: Box,
    kind: Part['kind'],
    color: Part['color'],
    group?: string,
    outline = false,
  ) => {
    parts.push({ ...b, name, group, kind, color, outline });
  };
  function text(
    name: string,
    v: string | undefined,
    b: Box,
    size: number,
    min: number,
    color: Part['color'],
    bold: boolean,
    group?: string,
    center = false,
  ) {
    if (!v) return;
    const measured = fit(v, font, b.w, b.h, size, min, bold);
    if (!measured)
      throw Error('Diagram needs more room for ' + name + '. Shorten the text or split the diagram.');
    parts.push({
      ...b,
      group,
      name,
      kind: 'text',
      text: measured.text,
      size: measured.size,
      color,
      bold,
      center,
    });
  }
  if (s.mermaid && s.processData && (s.processData.steps.length > 8 || /%%\s+role\s/m.test(s.mermaid))) {
    const scene = workflowLayout(s.mermaid, 1100, (t) => t.length * 8, true);
    if (!scene) {
      const paths = decisionPaths(s.processData, font, top);
      if (paths) return paths;
      throw Error('This workflow needs more room. Split at a phase boundary.');
    }
    const margin = scene.edges.some((e) => e.to.x < e.from.x) ? 0.22 : 0;
    const sx = 9 / scene.width,
      sy = (height - 2 * margin) / scene.height;
    const X = (x: number) => 0.5 + x * sx,
      Y = (y: number) => top + margin + y * sy;
    for (const [i, n] of scene.nodes.entries()) {
      const group = 'Step ' + (i + 1);
      const b = box(X(n.x - n.w / 2), Y(n.y - n.h / 2), n.w * sx, n.h * sy);
      groups.set(group, b);
      const [fill, border] =
        n.role === 'failure' ? ['FFE5E2', 'CE3D36'] : n.role ? ['DFF8E8', '29995B'] : ['F3F4F4', 'A3AAB0'];
      parts.push({
        ...b,
        group,
        name: group + ' box',
        kind: 'rect',
        color: 'tint',
        flowStyle: { role: n.role, fill, border, dashed: n.question },
      });
      text(
        group + ' title',
        n.label,
        box(b.x + 0.026, b.y + 0.006, b.w - 0.052, b.h - 0.012),
        12,
        9,
        'ink',
        true,
        group,
        true,
      );
    }
    for (const e of scene.edges) {
      const from = scene.nodes.indexOf(e.from) + 1,
        to = scene.nodes.indexOf(e.to) + 1;
      const points = e.points.map((p) => ({ x: X(p.x), y: Y(p.y) }));
      // Office reattaches elbows to the centers of shape sides. Separate the
      // entry route from a return by using the free top and bottom sites.
      const a = groups.get('Step ' + from)!,
        b = groups.get('Step ' + to)!;
      if (Math.abs(points[0].x - a.x) < 0.001 && points[1].x < a.x && e.from.question) {
        const x = a.x + a.w / 2;
        points.splice(0, 1, { x, y: a.y }, { x, y: a.y - 0.18 });
        points[2].y = a.y - 0.18;
      }
      if (
        e.from.x < e.to.x &&
        e.from.y > e.to.y &&
        scene.edges.some((other) => other.to === e.from && other.from.x > e.from.x)
      ) {
        const x = a.x + a.w / 2,
          y = a.y + a.h + 0.18;
        points[1].y = y;
        points.splice(0, 1, { x, y: a.y + a.h }, { x, y });
      }
      const port = (a: { x: number; y: number }, b: { x: number; y: number }) =>
        Math.abs(a.x - b.x) > 0.001 ? (b.x > a.x ? 3 : 1) : b.y > a.y ? 2 : 0;
      const name = 'Edge ' + from + ' to ' + to;
      const start = port(points[0], points[1]),
        end = port(points.at(-1)!, points.at(-2)!);
      if (
        points.length >= 4 &&
        (Math.abs(points[0].x - points.at(-1)!.x) < 0.001 || Math.abs(points[0].y - points.at(-1)!.y) < 0.001)
      )
        throw Error('This return path needs more room for an editable connector.');
      diagram.wires.push({ name, points, from, to, start, end, label: e.label });
      if (e.tag) {
        const dx = e.tag.x < e.from.x || points.length === 3 ? -0.209 : 0.23;
        const b = box(X(e.tag.x) + dx - 0.145, Y(e.tag.y) - 0.09, 0.29, 0.18);
        parts.push({ ...b, kind: 'rect', name: name + ' background', color: 'background' });
        text(name + ' label', e.label, b, 10, 9, 'ink', true, undefined, true);
      }
    }
    return diagram;
  }
  if (s.type === 'timeline') {
    if (s.timelineData?.gantt) return ganttDiagram(s.timelineData, font, top);
    const t = s.timelineData!,
      vertical = t.orientation === 'vertical',
      count = t.events.length;
    const pitch = (vertical ? height : 9) / count;
    const axis = vertical ? 0.7 : top + 0.88;
    if (count > 1)
      add(
        'Time axis',
        vertical
          ? box(axis - 0.012, top + pitch / 2, 0.024, height - pitch)
          : box(0.65, axis - 0.012, 9 - pitch, 0.024),
        'rect',
        'accent',
      );
    t.events.forEach((v, i) => {
      const name = 'Milestone ' + (i + 1),
        x = 0.5 + (vertical ? 0 : pitch * i),
        y = top + (vertical ? pitch * i : 0);
      const b = vertical
        ? box(x + 0.1, y + 0.04, 8.9, pitch - 0.08)
        : box(x + 0.05, y + 0.05, pitch - 0.15, height - 0.1);
      groups.set(name, b);
      add(
        name + ' marker',
        box(vertical ? axis - 0.1 : x + 0.05, vertical ? y + pitch / 2 - 0.1 : axis - 0.1, 0.2, 0.2),
        'ellipse',
        'accent',
        name,
      );
      text(
        name + ' date',
        v.date,
        vertical ? box(x + 0.48, b.y, 1.61, b.h) : box(b.x, b.y, b.w, 0.63),
        16,
        11,
        'accent',
        true,
        name,
      );
      text(
        name + ' title',
        v.title,
        vertical ? box(x + 2.23, b.y, 2.6, b.h) : box(b.x, y + 1.08, b.w, 0.76),
        17,
        12,
        'ink',
        true,
        name,
      );
      text(
        name + ' detail',
        v.description,
        vertical ? box(x + 5, b.y, 4, b.h) : box(b.x, y + 1.86, b.w, height - 1.91),
        14,
        11,
        'muted',
        false,
        name,
      );
    });
    return diagram;
  }
  const d = s.swimlaneData ?? s.processData!,
    vertical = d.orientation === 'vertical',
    lanes = d.lanes;
  const edges = d.edges ?? linear(d.steps);
  const nodes = new Map<number, Box>();
  let area = box(0.5, top, 9, height);
  if (!lanes && !d.edges && !d.steps.some(step => step.kind && !['task', 'fork', 'join'].includes(step.kind))) {
    const count = d.steps.length,
      gap = vertical ? 0.23 : 0.42;
    const pitch = ((vertical ? height : 9) + gap) / count;
    d.steps.forEach((step, i) => {
      const name = 'Step ' + step.number;
      const b = vertical
        ? box(0.55, top + pitch * i, 8.9, pitch - gap)
        : box(0.5 + pitch * i, top + 0.12, pitch - gap, height - 0.16);
      groups.set(name, b);
      nodes.set(step.number, b);
      const key = step.icon ?? concept(step.title);
      const icon = key ? (vertical ? 0.34 : 0.43) : 0;
      const slot = box(b.x, vertical ? b.y + (b.h - icon) / 2 : b.y, icon, icon);
      if (key)
        parts.push({
          ...slot,
          group: name,
          name: name + ' symbol',
          kind: 'icon',
          color: 'accent',
          text: key,
        });
      if (d.showNumbers !== false)
        text(
          name + ' number',
          String(step.number),
          box(b.x + (icon ? icon + 0.12 : 0), key ? slot.y : b.y, 0.52, icon || 0.43),
          16,
          11,
          'accent',
          true,
          name,
        );
      text(
        name + ' title',
        step.title,
        vertical ? box(b.x + 1, b.y, 3.25, b.h) : box(b.x, b.y + 0.56, b.w, 0.83),
        17,
        12,
        'ink',
        true,
        name,
      );
      text(
        name + ' detail',
        step.description,
        vertical ? box(b.x + 4.65, b.y, 4.25, b.h) : box(b.x, b.y + 1.48, b.w, b.h - 1.48),
        14,
        11,
        'muted',
        false,
        name,
      );
    });
  } else {
    if (lanes) {
      const pitch = (vertical ? 9 : height) / lanes.length;
      const header = vertical ? 0.46 : 1.44;
      area = vertical
        ? box(0.5, top + header, 9, height - header)
        : box(0.5 + header, top, 9 - header, height);
      lanes.forEach((owner, i) => {
        const b = vertical ? box(0.5 + i * pitch, top, pitch, height) : box(0.5, top + i * pitch, 9, pitch);
        const name = 'Lane ' + (i + 1);
        add(name, b, 'rect', i % 2 ? 'background' : 'tint');
        add(
          name + ' header',
          box(b.x, b.y, vertical ? b.w : header, vertical ? header : b.h),
          'rect',
          'accent',
        );
        text(
          name + ' owner',
          owner,
          box(b.x + 0.07, b.y + 0.025, (vertical ? b.w : header) - 0.14, (vertical ? header : b.h) - 0.05),
          13,
          10,
          'background',
          true,
          undefined,
          true,
        );
      });
    }
    const level = ranks(d, edges),
      count = Math.max(...level.values()) + 1;
    const stride = (vertical ? area.h : area.w) / count;
    for (const step of d.steps) {
      const rank = level.get(step.number)!;
      const peers = d.steps.filter((v) => level.get(v.number) === rank);
      const lane = lanes ? lanes.indexOf(step.lane!) : peers.indexOf(step);
      const pitch = (vertical ? area.w : area.h) / (lanes?.length ?? peers.length);
      const w = Math.min(expand && step.description ? 4.4 : 2.65, (vertical ? pitch : stride) - 0.38);
      const h = Math.min(
        step.description ? (expand ? 2.05 : 1.08) : 0.7,
        (vertical ? stride : pitch) - (vertical ? 0.19 : 0.29),
      );
      const x = area.x + (vertical ? (lane + 0.5) * pitch : (rank + 0.5) * stride) - w / 2;
      const y = area.y + (vertical ? (rank + 0.5) * stride : (lane + 0.5) * pitch) - h / 2;
      const b = box(x, y, w, h),
        name = 'Step ' + step.number;
      if (w < 0.92 || h < 0.35)
        throw Error('Diagram needs more room. Split this graph into smaller workflows.');
      groups.set(name, b);
      nodes.set(step.number, b);
      const decision =
        step.kind === 'decision' ||
        (step.kind !== 'fork' && edges.filter((e) => e.from === step.number).length > 1);
      const body = !step.icon && !step.description
        ? flowBody(step.kind, b, step.title, font, s.mermaid ? 10 : 12, d.showNumbers !== false)
        : undefined;
      add(name + ' body', b, body?.kind ?? 'rect', decision ? 'accent' : 'background', name, true);
      const color = decision ? 'background' : 'ink';
      if (body) {
        const a = body.text;
        const offset = d.showNumbers === false ? 0 : 0.3;
        if (offset) text(name + ' number', String(step.number), {...a, w: 0.26}, 12, 10,
          decision ? 'background' : 'accent', true, name, true);
        text(name + ' title', step.title, {...a, x:a.x+offset, w:a.w-offset},
          15, s.mermaid ? 10 : 12, color, true, name, true);
        continue;
      }
      const num = d.showNumbers !== false,
        left = (num ? 0.31 : 0.055) + (step.icon?.length ? 0.31 : 0);
      if (step.icon)
        parts.push({
          ...box(x + left - 0.3, y + (h - 0.24) / 2, 0.24, 0.24),
          name: name + ' symbol',
          group: name,
          kind: 'icon',
          text: step.icon,
          color: decision ? 'background' : 'accent',
        });
      if (num)
        text(
          name + ' number',
          String(step.number),
          box(x + 0.02, y, 0.26, h),
          12,
          10,
          decision ? 'background' : 'accent',
          true,
          name,
          true,
        );
      const th = step.description
        ? [0.48, 0.36, 0.57, 0.28, 0.67].map(ratio => ratio * h).find(height =>
            fit(step.title, font, w - left - 0.045, height, 14, 10, true) &&
            fit(step.description!, font, w - left - 0.045, h - height - 0.025, 11, 10)) ?? h * 0.48
        : h - 0.025;
      text(
        name + ' title',
        step.title,
        box(x + left, y + 0.012, w - left - 0.045, th),
        step.description ? 14 : 15,
        10,
        color,
        true,
        name,
        true,
      );
      text(
        name + ' detail',
        step.description,
        box(x + left, y + th + 0.015, w - left - 0.045, h - th - 0.025),
        11,
        10,
        decision ? 'background' : 'muted',
        false,
        name,
        true,
      );
    }
  }
  diagram.wires = d.showArrows === false ? [] : route(edges, nodes, area, font, !!lanes && vertical);
  for (const e of diagram.wires)
    if (e.labelBox) text(e.name + ' label', e.label, e.labelBox, 12, 10, 'accent', true, undefined, true);
  return diagram;
}

export function validatedWorkflow(s: Frame) {
  if (s.processData && s.swimlaneData) throw Error('Supply only one workflow definition.');
  const d = flow.parse(s.swimlaneData ?? s.processData);
  if (s.type === 'swimlane' && !d.lanes) throw Error('A swimlane needs named lanes.');
  validateGraph(d);
  return d;
}

export function diagramPages(s: Frame, font: string, compact: boolean, pack = false, expected = 1): Frame[] {
  const t = s.type === 'timeline' ? events.parse(s.timelineData) : undefined;
  if (t?.gantt) t.events = orderedRows(t.events, t.gantt.periods);
  const d = t ? undefined : validatedWorkflow(s);
  const pages: Frame[] = [];
  const total = t?.events.length ?? d!.steps.length;
  const graph = !!(d?.lanes || d?.edges);
  const cap = graph ? total : t?.gantt ? 14 : pack ? 6 : compact ? 3 : 4;
  for (let i = 0; i < total;) {
    let length = Math.min(cap, total - i);
    if (!graph) {
      const remaining = total-i;
      const parts = Math.max(Math.ceil(remaining/cap),Math.min(remaining,expected-pages.length));
      length = Math.ceil(remaining/parts);
    }
    for (;;) {
      // Prefer a break before an entire phase to orphaning an approval.
      if (t?.gantt && i + length < total && t.events[i + length].phase) {
        let cut = length;
        while (cut && t.events[i + cut - 1].phase === t.events[i + length].phase) cut--;
        if (cut) length = cut;
      }
      const frame = { ...s };
      if (t) frame.timelineData = { ...t, events: t.events.slice(i, i + length) };
      else if (s.swimlaneData) frame.swimlaneData = { ...d!, lanes: d!.lanes! };
      else frame.processData = { ...d!, steps: d!.steps.slice(i, i + length) };
      try {
        frame.diagram = layoutDiagram(frame, font);
        pages.push(frame);
        i += length;
        break;
      } catch (err) {
        if (!(err instanceof Error && /needs more room|No clear route/.test(err.message))) throw err;
        // Explicit edges cannot be split across pages. Try a different
        // direction only when no orientation or named lanes were specified.
        if (graph) {
          if (d!.lanes || s.processData?.orientation) throw err;
          frame.processData = { ...frame.processData!, orientation: 'vertical' };
          frame.diagram = layoutDiagram(frame, font);
          pages.push(frame);
          i += length;
          break;
        }
        if (length === 1) throw err;
        length--;
      }
    }
  }
  return pages;
}
