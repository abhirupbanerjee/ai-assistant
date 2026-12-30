import type { Frame } from './storyboard';
import { layoutDiagram } from './diagram';
import { connectorGeometry, overlap, type Box } from './routing';
import { fontFor } from './measure';

const all = (e: Document | Element, q: string) => Array.from(e.getElementsByTagName(q));
const num = (e: Element | undefined, k: string) => (e?.hasAttribute(k) ? Number(e.getAttribute(k)) : NaN);
const attr = (e: Element | undefined, k: string) => e?.getAttribute(k);
const norm = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const value = (e: Element) =>
  norm(
    all(e, 'a:t')
      .map((t) => t.textContent)
      .join(''),
  );
const same = (a: number, b: number) => Math.abs(a - b) < 0.0001;
function at(t: Element, b: Box, child = false) {
  const o = all(t, child ? 'a:chOff' : 'a:off')[0],
    size = all(t, child ? 'a:chExt' : 'a:ext')[0];
  return (
    same(num(o, 'x') / 914400, b.x) &&
    same(num(o, 'y') / 914400, b.y) &&
    same(num(size, 'cx') / 914400, b.w) &&
    same(num(size, 'cy') / 914400, b.h)
  );
}
const transform = (e: Element) => all(e, 'a:xfrm')[0];
function positioned(e: Element, b: Box) {
  const t = transform(e);
  return (
    !!t &&
    at(t, b) &&
    !['rot', 'flipH', 'flipV'].some((k) => t.hasAttribute(k) && !['0', 'false'].includes(t.getAttribute(k)!))
  );
}

// Read the serialized shapes, independently of the layout object the renderer
// used. A connector count alone cannot distinguish a return from a duplicate.
export function inspectDiagram(doc: Document, frame: Frame) {
  const issues: string[] = [];
  for (const tag of ['a:grpSpLocks', 'a:spLocks', 'a:cxnSpLocks', 'a:picLocks']) {
    if (
      all(doc, tag).some((el) =>
        ['noMove', 'noSelect', 'noTextEdit', 'noUngrp', 'noResize'].some((k) =>
          ['1', 'true'].includes(el.getAttribute(k) ?? ''),
        ),
      )
    )
      issues.push('Diagram contains locked objects.');
  }
  const plan = frame.exhibit ? frame.diagram! : layoutDiagram(frame, frame.diagram?.font ?? fontFor(), frame.diagram?.bodyTop);
  const objects = new Map<string, Element>(),
    ids = new Set<string>();
  for (const nv of all(doc, 'p:cNvPr')) {
    const name = attr(nv, 'name'),
      id = attr(nv, 'id');
    if (!name) continue;
    if (['true', '1'].includes(nv.getAttribute('hidden') ?? ''))
      issues.push('Hidden diagram object ' + name + '.');
    if (!id || ids.has(id)) issues.push('Invalid or duplicate shape ID.');
    if (id) ids.add(id);
    if (objects.has(name)) issues.push('Duplicate object ' + name);
    objects.set(name, nv.parentNode!.parentNode as Element);
  }
  const idOf = (name: string) => {
    const e = objects.get(name);
    return e && attr(all(e, 'p:cNvPr')[0], 'id');
  };
  if (all(doc, 'p:grpSp').length !== plan.groups.size) issues.push('Wrong number of editable groups.');
  const placed: Box[] = [];
  for (const [name, b] of plan.groups) {
    const group = objects.get(name);
    if (group?.tagName !== 'p:grpSp' || !positioned(group, b) || !at(transform(group), b, true)) {
      issues.push('Missing group, wrong lane or incorrect layout for ' + name + '.');
    }
    if (placed.some((r) => overlap(r, b, -0.001))) issues.push('Overlapping diagram groups.');
    placed.push(b);
  }
  for (const p of plan.parts) {
    const el = objects.get(p.name);
    const vector =
      frame.exhibit ||
      (!frame.replaceableIcons &&
        (frame.processData ?? frame.swimlaneData)?.steps.find((s) => 'Step ' + s.number === p.group)?.icon);
    if (
      !el ||
      el.tagName !== (p.kind === 'icon' && !vector ? 'p:pic' : 'p:sp') ||
      !positioned(el, p) ||
      (p.group ? el.parentNode !== objects.get(p.group) : el.parentNode?.nodeName !== 'p:spTree')
    ) {
      issues.push('Missing, misplaced or detached ' + p.name + '.');
      continue;
    }
    if (vector && p.kind === 'icon' && !all(el, 'a:custGeom').length)
      issues.push('Editable icon missing ' + p.name);
    if (!frame.exhibit && (p.x < 0.49 || p.y < (plan.bodyTop ?? 1.56) - 0.01 || p.x + p.w > 9.51 || p.y + p.h > 5.01))
      issues.push('Diagram spillover at ' + p.name + '.');
    if (p.kind !== 'text' && p.kind !== 'icon') {
      if (attr(all(el, 'a:prstGeom')[0], 'prst') !== (p.flowStyle?'roundRect':p.kind))
        issues.push('Changed diagram shape ' + p.name + '.');
    }
    if (p.kind === 'text') {
      const runs = all(el, 'a:rPr');
      if (value(el) !== norm(p.text!) || !runs.length || runs.some((r) => num(r, 'sz') !== p.size! * 100))
        issues.push('Changed text or type size at ' + p.name + '.');
    }
  }
  const workflow = frame.swimlaneData ?? frame.processData;
  // Verify each step against the requested owner, even if the layout engine
  // were to assign the wrong row or column consistently across both passes.
  if (workflow?.lanes) {
    for (const step of workflow.steps) {
      const lane = plan.parts.find((p) => p.name === 'Lane ' + (workflow.lanes!.indexOf(step.lane!) + 1));
      const group = plan.groups.get('Step ' + step.number);
      if (
        !group ||
        !lane ||
        group.x < lane.x ||
        group.y < lane.y ||
        group.x + group.w > lane.x + lane.w ||
        group.y + group.h > lane.y + lane.h
      )
        issues.push('Incorrect lane assignment at step ' + step.number + '.');
    }
  }
  const data = frame.timelineData ?? workflow;
  if (data && (!workflow || (!workflow.lanes && !workflow.edges))) {
    const axis = frame.timelineData?.gantt || data.orientation === 'vertical' ? 'y' : 'x';
    const boxes = [...plan.groups.values()];
    if (boxes.some((b, i) => i > 0 && b[axis] <= boxes[i - 1][axis]))
      issues.push('Incorrect diagram orientation or order.');
  }
  if (all(doc, 'p:cxnSp').length !== plan.wires.length) issues.push('Missing or extra diagram connections.');
  for (const wire of plan.wires) {
    const edge = objects.get(wire.name);
    if (edge?.tagName !== 'p:cxnSp') {
      issues.push('Missing branch ' + wire.name + '.');
      continue;
    }
    const line = all(edge, 'a:ln')[0];
    if (
      !line ||
      !(num(line, 'w') > 0) ||
      all(line, 'a:noFill').length ||
      !all(line, 'a:solidFill').length ||
      all(line, 'a:alpha').some((a) => num(a, 'val') === 0)
    )
      issues.push('Invisible branch ' + wire.name + '.');
    const a = all(edge, 'a:stCxn')[0],
      b = all(edge, 'a:endCxn')[0];
    if (
      !a ||
      !b ||
      attr(a, 'id') !== idOf('Step ' + wire.from) ||
      attr(b, 'id') !== idOf('Step ' + wire.to) ||
      num(a, 'idx') !== wire.start ||
      num(b, 'idx') !== wire.end ||
      attr(all(edge, 'a:tailEnd')[0], 'type') !== 'triangle'
    )
      issues.push('Detached or misdirected branch ' + wire.name + '.');
    const geo = connectorGeometry(wire),
      t = transform(edge),
      adj = all(edge, 'a:gd');
    if (
      !t ||
      !at(t, geo) ||
      num(t, 'rot') !== geo.rotate ||
      num(t, 'flipH') !== +geo.flipH ||
      num(t, 'flipV') !== +geo.flipV ||
      attr(all(edge, 'a:prstGeom')[0], 'prst') !== geo.preset ||
      adj.length !== geo.adj.length ||
      adj.some((a, k) => attr(a, 'name') !== 'adj' + (k + 1) || attr(a, 'fmla') !== 'val ' + geo.adj[k])
    )
      issues.push('Incorrect connector route for ' + wire.name + '.');
  }
  return issues;
}
