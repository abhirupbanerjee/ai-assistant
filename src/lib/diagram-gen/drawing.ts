import { workflowLayout } from './workflow';
// This function also runs in the isolated browser and in offline HTML.
// Keep all helpers local. No application closure or source data is serialized.
function prepareSvg(svg: string, code: string, available: number, layout: typeof workflowLayout) {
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
    for (const connector of connectors) {
      // The parsed SVG is detached. Read endpoints rather than asking the
      // layout engine to measure paths before they have a document.
      const points =
        connector.tagName === 'line'
          ? ['x1', 'y1', 'x2', 'y2'].map((key) => Number(connector.getAttribute(key)))
          : connector
              .getAttribute('d')
              ?.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi)
              ?.map(Number);
      if (!points || points.length < 4 || !points.every(Number.isFinite)) continue;
      const x = (points[0] + points[points.length - 2]) / 2;
      let y = (points[1] + points[points.length - 1]) / 2 - 13;
      const next = connector.nextElementSibling;
      const [x1, y1] = points;
      const [x2, y2] = points.slice(-2);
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
  if (/^C4/i.test(code) && !/UpdateRelStyle/i.test(code)) positionRelationships(root);
  if (/^(?:C4|pie)/i.test(code)) frameDiagram(root, /^C4/i.test(code));
  const [, , width, height] = (root.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
  if (!(width > 0 && height > 0 && Number.isFinite(width + height)))
    throw Error('Missing diagram dimensions.');
  // Drop crowded intermediate date ticks without changing the time scale.
  if (/^gantt\b/i.test(code)) {
    const ticks = Array.from(root.querySelectorAll('.tick text'));
    const maxChars = Math.max(1, ...ticks.map((tick) => tick.textContent?.length || 0));
    const every = Math.ceil((ticks.length * (maxChars * 8 + 12)) / Math.max(1, width - 150));
    ticks.forEach((tick, index) => {
      if (index % every) tick.remove();
      else (tick as SVGElement).style.fontSize = '14px';
    });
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
  return prepareSvg(svg, code, available, workflowLayout);
}

// Include both pure functions explicitly. tsx names nested functions in development.
export function drawingScript() {
  return (
    '((prepare, layout) => (svg, code, width = 1100) => prepare(svg, code, width, layout))(' +
    '((__name)=>(' +
    prepareSvg.toString() +
    '))((f)=>f),((__name)=>(' +
    workflowLayout.toString() +
    '))((f)=>f))'
  );
}
