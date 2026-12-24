import { workflowLayout } from './workflow';
// Mermaid block grids give every top-level row the tallest group's height.
// Trim only single-cell rows below the last connector. Nothing crossing a
// removed band may move independently (including arrowheads and edge labels).
export function compactBlockRows(root: SVGSVGElement) {
  if (root.getAttribute('aria-roledescription') !== 'block' ||
      !root.querySelector('rect.composite') || root.querySelector('g.node g.node, .edgeLabel')) return;
  const view = root.viewBox.baseVal;
  const nodes = [];
  for (const group of root.querySelectorAll<SVGGElement>('g.node')) {
    const rect = group.querySelector<SVGRectElement>(':scope > rect');
    const label = group.querySelector<SVGForeignObjectElement>('.label foreignObject');
    const pos = group.getAttribute('transform')?.match(/^translate\(([-.\d]+)[, ]+([-.\d]+)\)$/);
    if (!rect || !label || !pos || !label.height.baseVal.value) return;
    const height = rect.height.baseVal.value;
    const top = +pos[2] - height / 2;
    nodes.push({ group, rect, label, x: +pos[1], top, bottom: top + height,
      composite: rect.classList.contains('composite') });
  }
  const leaves = nodes.filter(n => !n.composite);
  if (!leaves.length) return;
  const padding = Math.min(...leaves.map(n => n.bottom - n.top - n.label.height.baseVal.value));
  if (padding < 0 || padding > 64) return;
  let edgeBottom = -Infinity;
  for (const path of root.querySelectorAll('path.flowchart-link')) {
    const d = path.getAttribute('d') || '';
    if (!/^[MLC, .\d-]+$/.test(d) || path.hasAttribute('transform')) return;
    const coords = d.match(/-?[\d.]+/g);
    if (!coords || coords.length % 2) return;
    for (let i = 1; i < coords.length; i += 2) edgeBottom = Math.max(edgeBottom, +coords[i]);
  }
  const cuts: { end: number; amount: number }[] = [];
  for (const cell of leaves) {
    const keep = cell.label.height.baseVal.value + padding;
    if (cell.bottom - cell.top < keep * 2 || cell.top + keep / 2 < edgeBottom) continue;
    if (nodes.some(n => n !== cell && n.top < cell.bottom && n.bottom > cell.top &&
        !(n.composite && n.top <= cell.top && n.bottom >= cell.bottom))) continue;
    cuts.push({ end: cell.bottom, amount: cell.bottom - cell.top - keep });
  }
  if (!cuts.length) return;
  // A two-way link into an oversized row can double back at its tip.
  // Anchor both arrowheads outside their boxes. Bypass intervening rows
  // through the side gutter only when both cells reach the same edge.
  for (const path of root.querySelectorAll('path.flowchart-link[marker-start][marker-end]')) {
    const coords = path.getAttribute('d')?.match(/-?[\d.]+/g)?.map(Number);
    if (!coords) continue;
    const [x, y] = coords;
    const [x2, y2] = coords.slice(-2);
    const from = leaves.find(n => Math.abs(n.bottom - y) <= 5 && Math.abs(n.x - x) < n.rect.width.baseVal.value / 2);
    const to = leaves.find(n => Math.abs(n.top - y2) <= 5 && Math.abs(n.x - x2) < n.rect.width.baseVal.value / 2);
    if (!from || !to || to.top - from.bottom < 16) continue;
    const between = leaves.filter(n => n.top >= from.bottom && n.bottom <= to.top);
    if (!between.length) {
      path.setAttribute('d', 'M' + x + ',' + (from.bottom + 4) + ' L' + x2 + ',' + (to.top - 4));
      continue;
    }
    const side = x2 >= from.x ? 1 : -1;
    const edge = from.x + side * from.rect.width.baseVal.value / 2;
    const gutter = edge + side * 24;
    if (Math.abs(to.x + side * to.rect.width.baseVal.value / 2 - edge) > 1 ||
        gutter < view.x || gutter > view.x + view.width ||
        between.some(n => (n.x - edge) * side + n.rect.width.baseVal.value / 2 > 1)) continue;
    if (cuts.some(c => c.end <= to.bottom)) continue;
    const anchor = edge + side * 4;
    path.setAttribute('d', 'M' + anchor + ',' + (from.top + from.bottom) / 2 +
      ' H' + gutter + ' V' + (to.top + to.bottom) / 2 + ' H' + anchor);
  }
  const shift = (y: number) => cuts.reduce((pos, cut) => cut.end <= y ? pos - cut.amount : pos, y);
  for (const node of nodes) {
    const { group, rect, label, x, top, bottom, composite } = node;
    const height = shift(bottom) - shift(top);
    group.setAttribute('transform', 'translate(' + x + ',' + (shift(top) + height / 2) + ')');
    rect.setAttribute('height', String(height));
    rect.setAttribute('y', String(-height / 2));
    // Mermaid centers group titles behind their children. Use the free header
    // strip where the title fits, keeping the links clear down the middle.
    if (composite) {
      const children = leaves.filter(n => n.top >= top && n.bottom <= bottom);
      const room = Math.min(...children.map(n => n.top - top));
      if (children.length && room >= label.height.baseVal.value + 8 &&
          label.width.baseVal.value + 12 < rect.width.baseVal.value / 3) {
        label.parentElement?.setAttribute('transform',
          'translate(' + (12 - rect.width.baseVal.value / 2) + ',' + (8 - height / 2) + ')');
      }
    }
  }
  view.height = shift(view.y + view.height) - view.y;
}

// This function also runs in the isolated browser and in offline HTML.
// Keep all helpers local. No application closure or source data is serialized.
function prepareSvg(svg: string, code: string, available: number, layout: typeof workflowLayout, compact: typeof compactBlockRows) {
  // Mermaid places both directions of a C4 exchange at the same midpoint.
  // Center the labels on the actual connector and separate reciprocal messages.
  function positionRelationships(root: SVGSVGElement) {
    const used: { x: number; y: number }[] = [];
    const connectors = root.querySelectorAll<SVGGeometryElement>(
      'g > line[marker-end],g > path[marker-end],g > line[marker-start],g > path[marker-start]',
    );
    // C4's straight links can pass right through a sibling component. Route
    // around a row of intervening boxes, preserving marker direction.
    const boxes = Array.from(root.querySelectorAll('rect[fill]:not([fill="none"])'), (r) => ({
      x: Number(r.getAttribute('x')),
      y: Number(r.getAttribute('y')),
      w: Number(r.getAttribute('width')),
      h: Number(r.getAttribute('height')),
    }));
    const boundaries = Array.from(root.querySelectorAll('rect[fill="none"][stroke-dasharray]'), (r) => ({
      x: Number(r.getAttribute('x')),
      y: Number(r.getAttribute('y')),
      w: Number(r.getAttribute('width')),
      h: Number(r.getAttribute('height')),
    }));
    // Reciprocal calls share a midpoint. Offset the two shafts to opposite
    // sides, then position their labels outside the pair.
    const paths = Array.from(connectors).map((connector) => {
      // The parsed SVG is detached. Read endpoints rather than asking the
      // layout engine to measure paths before they have a document.
      const points =
        connector.tagName === 'line'
          ? ['x1', 'y1', 'x2', 'y2'].map((key) => Number(connector.getAttribute(key)))
          : connector
              .getAttribute('d')
              ?.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi)
              ?.map(Number);
      return { connector, points };
    });
    for (const { connector, points } of paths) {
      if (!points || points.length < 4 || !points.every(Number.isFinite)) continue;
      const x = (points[0] + points[points.length - 2]) / 2;
      let y = (points[1] + points[points.length - 1]) / 2 - 13;
      const next = connector.nextElementSibling;
      const [x1, y1] = points;
      const [x2, y2] = points.slice(-2);
      const horizontal = Math.abs(y1 - y2) < 24 && Math.abs(x1 - x2) > 60;
      const paired =
        horizontal &&
        paths.some(
          ({ points: p }) =>
            p &&
            p.length >= 4 &&
            Math.abs(p[0] - x2) < 4 &&
            Math.abs(p.at(-2)! - x1) < 4 &&
            Math.abs(p[1] - y2) < 16 &&
            Math.abs(p.at(-1)! - y1) < 16,
        );
      const obstacles = boxes.filter(
        (b) =>
          b.x > Math.min(x1, x2) &&
          b.x + b.w < Math.max(x1, x2) &&
          Math.min(y1, y2) >= b.y &&
          Math.max(y1, y2) <= b.y + b.h,
      );
      if (obstacles.length) {
        const bend = Math.max(...obstacles.map((b) => b.y + b.h)) + 42;
        const offset = 24 * Math.sign(x2 - x1);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        for (const attr of Array.from(connector.attributes))
          if (!/^[xy][12]$/.test(attr.name)) path.setAttribute(attr.name, attr.value);
        path.setAttribute(
          'd',
          'M' +
            x1 +
            ',' +
            y1 +
            ' H' +
            (x1 + offset) +
            ' V' +
            bend +
            ' H' +
            (x2 - offset) +
            ' V' +
            y2 +
            ' H' +
            x2,
        );
        connector.replaceWith(path);
        y = bend - 10;
      }
      if (!obstacles.length && paired) {
        const offset = x2 > x1 ? -12 : 12;
        connector.setAttribute('transform', 'translate(0 ' + offset + ')');
        y = (y1 + y2) / 2 + offset * 2.4;
      }
      // Keep protocol and verb together above the boundary stroke.
      for (const b of boundaries) {
        if (x < b.x || x > b.x + b.w) continue;
        for (const edge of [b.y, b.y + b.h]) {
          if (y >= edge - 34 && y <= edge + 12) y = edge - 40;
        }
      }
      for (let text = next; text?.tagName === 'text'; text = text.nextElementSibling) {
        while (used.some((p) => Math.abs(p.x - x) < 90 && Math.abs(p.y - y) < 18)) y += 22;
        text.setAttribute('x', String(x));
        text.setAttribute('y', String(y));
        text.setAttribute('paint-order', 'stroke');
        text.setAttribute('stroke', 'white');
        text.setAttribute('stroke-width', '3');
        used.push({ x, y });
        y += 20;
      }
    }
  }

  // C4 reserves screen-dependent space outside its shapes. Measure in SVG
  // units, then frame the content once for the preview and both downloads.
  function frameDiagram(root: SVGSVGElement, c4: boolean) {
    const stage = document.createElement('div');
    stage.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
    document.body.appendChild(stage);
    try {
      stage.appendChild(root);
      // Mermaid fits <<type>> into the measured width of type alone.
      // Centre the full label without squeezing the angle brackets together.
      if (c4) {
        for (const label of root.querySelectorAll<SVGTextElement>('text[textLength]')) {
          if (!label.textContent?.startsWith('<<')) continue;
          const x = Number(label.getAttribute('x')) + Number(label.getAttribute('textLength')) / 2;
          label.setAttribute('x', String(x));
          label.setAttribute('text-anchor', 'middle');
          label.removeAttribute('textLength');
          label.removeAttribute('lengthAdjust');
          label.removeAttribute('font-style');
        }
      }
      // A relationship label has to fit between adjacent components. Wrap
      // at word boundaries without changing its wording or shrinking the type.
      if (c4) {
        for (const text of root.querySelectorAll<SVGTextElement>('text[paint-order]')) {
          const edge = text.previousElementSibling;
          if (!edge || !['line', 'path'].includes(edge.tagName) || text.children.length !== 1) continue;
          const bbox = (edge as SVGGraphicsElement).getBBox();
          const label = text.textContent?.trim();
          if (!label || bbox.height > 24 || bbox.width < 65 || text.getComputedTextLength() < bbox.width - 8)
            continue;
          const words = label.split(/\s+/);
          if (words.length < 2) continue;
          const center = Number(text.getAttribute('y'));
          const down = center > bbox.y + bbox.height / 2;
          const x = text.getAttribute('x')!;
          const span = text.firstElementChild!;
          let split = 1;
          for (let i = 2; i < words.length; i++) {
            if (
              Math.abs(words.slice(0, i).join(' ').length - label.length / 2) <
              Math.abs(words.slice(0, split).join(' ').length - label.length / 2)
            )
              split = i;
          }
          const extra = span.cloneNode(false) as Element;
          span.textContent = words.slice(0, split).join(' ') + ' ';
          extra.textContent = words.slice(split).join(' ');
          extra.setAttribute('x', x);
          extra.setAttribute('dy', '1.15em');
          if (!down) text.setAttribute('y', String(center - 20));
          text.append(extra);
        }
      }
      const title = c4 ? root.querySelector(':scope > text:last-child') : null;
      if (title) {
        title.remove();
        const content = root.getBBox();
        title.setAttribute('x', String(content.x + content.width / 2));
        title.setAttribute('text-anchor', 'middle');
        title.setAttribute('y', String(content.y - 22));
        root.append(title);
      }
      const { x, y, width, height } = root.getBBox();
      if (width > 0 && height > 0)
        root.setAttribute('viewBox', [x - 14, y - 14, width + 28, height + 28].join(' '));
    } finally {
      stage.remove();
    }
  }

  const root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
  if (!root) throw Error('Diagram has no drawing.');
  compact(root);
  // Mermaid paints ER relationship labels on a translucent background.
  // Mask the line before the artwork is printed or exported to a bitmap.
  if (root.getAttribute('aria-roledescription') === 'er') {
    for (const label of root.querySelectorAll<SVGForeignObjectElement>('.edgeLabels foreignObject')) {
      const width = label.width.baseVal.value;
      const height = label.height.baseVal.value;
      if (!width || !height || !label.textContent?.trim()) continue;
      // Add breathing room without moving the label or changing the edge path.
      const mask = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      mask.setAttribute('x', String(label.x.baseVal.value - 3));
      mask.setAttribute('y', String(label.y.baseVal.value - 2));
      mask.setAttribute('width', String(width + 6));
      mask.setAttribute('height', String(height + 4));
      mask.style.cssText = 'fill:white;stroke:none;opacity:1';
      label.before(mask);
    }
  }
  // Route long diagonal block edges through an empty row gap, clear
  // of intermediate blocks. Leave composite grids and labeled paths alone.
  if (/^block(?:-beta)?\b/i.test(code) && !root.querySelector('g.node g.node, .edgeLabel')) {
    const boxes = Array.from(root.querySelectorAll('g.node')).flatMap((node) => {
      const rect = node.querySelector(':scope > rect');
      const m = node.getAttribute('transform')?.match(/^translate\(([-.\d]+)[, ]+([-.\d]+)\)$/);
      return rect && m
        ? [
            {
              x: +m[1],
              y: +m[2],
              w: Number(rect.getAttribute('width')),
              h: Number(rect.getAttribute('height')),
            },
          ]
        : [];
    });
    for (const edge of root.querySelectorAll('path.flowchart-link[marker-end]:not([marker-start])')) {
      const p = edge
        .getAttribute('d')
        ?.match(/-?[\d.]+/g)
        ?.map(Number);
      if (!p || p.length < 4) continue;
      const at = (x: number, y: number) =>
        boxes.find((b) => Math.abs(x - b.x) <= b.w / 2 + 6 && Math.abs(y - b.y) <= b.h / 2 + 6);
      const a = at(p[0], p[1]),
        b = at(p.at(-2)!, p.at(-1)!);
      if (!a || !b || Math.abs(a.x - b.x) < a.w || a.y === b.y) continue;
      const direction = Math.sign(b.y - a.y);
      const start = a.y + (direction * a.h) / 2,
        end = b.y - (direction * b.h) / 2;
      // For a fan-out, use the gap immediately before the destination.
      // The nearer branch leaves on the inside to avoid crossing the longer one.
      const between = boxes.filter(
        (c) => c !== a && c !== b && (c.y - a.y) * direction > 0 && (b.y - c.y) * direction > 0,
      );
      const exit = a.x + Math.sign(b.x - a.x) * a.w * (between.length ? -0.2 : 0.2);
      if (between.some((c) => Math.abs(exit - c.x) <= c.w / 2 + 6)) continue;
      const previous =
        Math.max(start * direction, ...between.map((c) => c.y * direction + c.h / 2)) * direction;
      if ((end - previous) * direction < 30) continue;
      const mid = (previous + end) / 2;
      edge.setAttribute(
        'd',
        'M' + exit + ',' + start + ' V' + mid + ' H' + b.x + ' V' + (end - 4 * direction),
      );
    }
  }
  if (/^C4/i.test(code) && !/UpdateRelStyle/i.test(code)) positionRelationships(root);
  if (/^(?:C4|pie|journey|timeline|architecture-beta)/i.test(code)) frameDiagram(root, /^C4/i.test(code));
  const [, , width, height] = (root.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
  if (!(width > 0 && height > 0 && Number.isFinite(width + height)))
    throw Error('Missing diagram dimensions.');
  // Calendar intervals can have a short final step. Measure the rendered
  // tick positions, preserving the first and last date when both fit.
  if (/^gantt\b/i.test(code)) {
    const stage = document.createElement('div');
    stage.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
    document.body.append(stage);
    const original = root.getAttribute('style');
    try {
      stage.append(root);
      root.style.cssText = 'max-width:none;width:' + width + 'px;height:' + height + 'px';
      const ticks = Array.from(root.querySelectorAll<SVGTextElement>('.tick text'));
      for (const tick of ticks) tick.style.fontSize = '16px';
      const labels = ticks
        .map((tick) => ({ tick, rect: tick.getBoundingClientRect() }))
        .sort((a, b) => a.rect.left - b.rect.left);
      let right = -Infinity;
      const end = labels.at(-1);
      for (const item of labels) {
        const { tick, rect } = item;
        if (
          rect.left < right + 10 ||
          (item !== labels[0] && item !== end && rect.right + 10 > end!.rect.left)
        ) {
          tick.remove();
        } else {
          right = rect.right;
        }
      }
    } finally {
      if (original === null) root.removeAttribute('style');
      else root.setAttribute('style', original);
      stage.remove();
    }
  }
  if (/^(flowchart|graph)\b/i.test(code) && available > 0) {
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx) {
      const font = 'system-ui, sans-serif';
      ctx.font = '600 16px ' + font;
      const scene = layout(code, available, (t) => ctx.measureText(t).width);
      // Keep Mermaid's rendering if the parser recognized different content.
      if (
        scene &&
        root.querySelectorAll('g.node').length === scene.nodes.length &&
        root.querySelectorAll('.flowchart-link').length === scene.edges.length
      ) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        function add(parent: SVGElement, tag: string, attrs: Record<string, string | number>, text?: string) {
          const child = document.createElementNS(ns, tag);
          for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, String(v));
          if (text !== undefined) child.textContent = text;
          parent.append(child);
          return child;
        }
        const { width, height } = scene;
        svg.id = root.id;
        svg.setAttribute('xmlns', ns);
        svg.setAttribute('width', '100%');
        svg.style.maxWidth = width + 'px';
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        svg.setAttribute('data-workflow', '1');
        svg.setAttribute('role', 'img');
        svg.setAttribute('font-family', font);
        svg.setAttribute('font-weight', '600');
        svg.setAttribute('text-anchor', 'middle');
        svg.setAttribute('fill', '#393e42');
        const edge = '#737b81';
        const desc = scene.edges
          .map((e) => e.from.label + ' → ' + (e.label ? e.label + ' → ' : '') + e.to.label)
          .join('. ');
        svg.setAttribute('aria-label', desc);
        add(svg, 'desc', {}, desc);
        for (const e of scene.edges) {
          const pts = e.points;
          let d = 'M' + pts[0].x + ' ' + pts[0].y;
          for (let i = 1; i < pts.length - 1; i++) {
            const p = pts[i],
              a = pts[i - 1],
              b = pts[i + 1];
            const r = Math.min(7, Math.hypot(p.x - a.x, p.y - a.y) / 2, Math.hypot(p.x - b.x, p.y - b.y) / 2);
            d +=
              ' L' +
              (p.x + Math.sign(a.x - p.x) * r) +
              ' ' +
              (p.y + Math.sign(a.y - p.y) * r) +
              ' Q' +
              p.x +
              ' ' +
              p.y +
              ' ' +
              (p.x + Math.sign(b.x - p.x) * r) +
              ' ' +
              (p.y + Math.sign(b.y - p.y) * r);
          }
          const end = pts.at(-1)!,
            prev = pts.at(-2)!;
          const angle = (Math.atan2(end.y - prev.y, end.x - prev.x) * 180) / Math.PI;
          const g = add(svg, 'g', {
            'data-from': e.from.id,
            'data-to': e.to.id,
            stroke: edge,
            'stroke-width': 1.35,
            fill: 'none',
          });
          add(g, 'path', { d: d + ' L' + end.x + ' ' + end.y, class: 'flowchart-link' });
          add(g, 'path', {
            d: 'M-7 -4 L-1 0 L-7 4',
            transform: 'translate(' + end.x + ' ' + end.y + ') rotate(' + angle + ')',
          });
        }
        for (const e of scene.edges)
          if (e.tag) {
            const { x, y } = e.tag;
            const g = add(svg, 'g', { class: 'edgeLabel' });
            add(g, 'rect', {
              x: x - 22,
              y: y - 12,
              width: 44,
              height: 24,
              rx: 12,
              fill: '#fff',
              stroke: '#c6cbcd',
            });
            add(g, 'text', { x, y: y + 5, 'font-size': 14 }, e.label);
          }
        for (const n of scene.nodes) {
          const { x, y, w, h, role, question } = n;
          const g = add(svg, 'g', {
            class: 'node',
            'data-node': n.id,
            'data-role': role || (question ? 'decision' : 'task'),
          });
          const [fill, stroke] =
            role === 'failure'
              ? ['#ffe5e2', '#ce3d36']
              : role
                ? ['#dff8e8', '#29995b']
                : question
                  ? ['#fafafa', '#a7adb0']
                  : ['#f3f4f4', '#ced2d3'];
          add(g, 'rect', {
            x: x - w / 2,
            y: y - h / 2,
            width: w,
            height: h,
            rx: Math.min(15, h / 4),
            fill,
            stroke,
            'stroke-width': role ? 1.6 : 1.1,
            'stroke-dasharray': question ? '3 3' : 'none',
          });
          const label = add(g, 'text', { class: 'nodeLabel', x, y, 'font-size': 16 });
          for (const [i, line] of n.lines.entries())
            add(
              label,
              'tspan',
              { x, y: y + 5 + (i - (n.lines.length - 1) / 2) * 19 },
              line + (i + 1 < n.lines.length ? ' ' : ''),
            );
        }
        return { svg: svg.outerHTML, width, height };
      }
    }
    // Keep explicit roles on conventional Mermaid layouts too. Author
    // styling, unrecognized IDs and exact-source mode have priority.
    if (!/^\s*(?:style|linkStyle|classDef|class|%%\s+layout original)\b|:::/im.test(code)) {
      const annotations = Array.from(
        code.matchAll(/^\s*%%\s+role\s+(\w+)\s+(checkpoint|failure|success)\s*$/gm),
      );
      const shapes = new Map<string, SVGElement>();
      root.querySelectorAll('g.node').forEach((n) => {
        const id = n.id.match(/^flowchart-(.+)-\d+$/)?.[1];
        const shape = n.querySelector<SVGElement>(':scope > rect,:scope > polygon,:scope > path');
        if (id && shape) shapes.set(id, shape);
      });
      if (
        annotations.every((a) => shapes.has(a[1])) &&
        new Set(annotations.map((a) => a[1])).size === annotations.length
      ) {
        for (const [, id, role] of annotations) {
          const shape = shapes.get(id)!;
          shape.style.fill = role === 'failure' ? '#ffe5e2' : '#dff8e8';
          shape.style.stroke = role === 'failure' ? '#ce3d36' : '#29995b';
          shape.parentElement?.setAttribute('data-role', role);
        }
      }
    }
  }
  return { svg: root.outerHTML, width, height };
}

export function prepareDrawing(svg: string, code: string, available = 1100) {
  return prepareSvg(svg, code, available, workflowLayout, compactBlockRows);
}

// Include the layout helpers explicitly. tsx names nested functions in development.
export function drawingScript() {
  return (
    '((prepare, layout, compact) => (svg, code, width = 1100) => prepare(svg, code, width, layout, compact))(' +
    '((__name)=>(' +
    prepareSvg.toString() +
    '))((f)=>f),((__name)=>(' +
    workflowLayout.toString() +
    '))((f)=>f),((__name)=>(' +
    compactBlockRows.toString() +
    '))((f)=>f))'
  );
}
