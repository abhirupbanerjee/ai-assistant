import { Path2D } from '@napi-rs/canvas';
import { DOMParser } from '@xmldom/xmldom';
import type Pptx from 'pptxgenjs';
import { icons } from './icons';

type SymbolName = keyof typeof icons;
const terms: Partial<Record<SymbolName, RegExp>> = {
  alert: /\b(risk|issue(?!\s+(?:a|an|the|new|replacement|ticket|tickets|receipt|permit|certificate)\b)|exception|alert|escalate|warning)\b/i,
  verify: /\b(verify|approve|approval|check|validate|confirm)\b/i,
  deadline: /\b(due|time|date|clock|schedule|deadline)\b/i,
  action: /\b(follow-up|action|respond)\b/i,
  owner: /\b(role|user|person|team|owner|staff|officer)\b/i,
  data: /\b(store|data|database|register|storage)\b/i,
  source: /\b(document|record|report|source|file|filing|intake|submission)\b/i,
  cost: /\b(cost|price|pay|balance|budget|capital|spending)\b/i,
  view: /\b(view|review|search|inspect|monitor)\b/i,
  location: /\b(place|location|site)\b/i,
  measure: /\b(measure|calculate|metric|trend)\b/i,
  process: /\b(exchange|flow|transfer|process)\b/i,
};
export function concept(label: string) {
  return (Object.keys(terms) as SymbolName[]).find((key) => terms[key]!.test(label));
}
// Read only the bundled, versioned Lucide subset. Skia normalizes arcs and
// relative paths to absolute line, quadratic and cubic drawing commands.
const paths = new Map<SymbolName, string>();
function normalize(key: SymbolName) {
  if (paths.has(key)) return paths.get(key)!;
  const doc = new DOMParser().parseFromString(icons[key], 'application/xml');
  let data = '';
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const n = (name: string) => Number(el.getAttribute(name));
    const p = new Path2D();
    switch (el.tagName) {
      case 'svg':
        continue;
      case 'path':
        data += new Path2D(el.getAttribute('d')!).toSVGString();
        continue;
      case 'circle':
      case 'ellipse':
        p.ellipse(n('cx'), n('cy'), n('r') || n('rx'), n('r') || n('ry'), 0, 0, 2 * Math.PI);
        p.closePath();
        break;
      case 'rect':
        p.roundRect(n('x'), n('y'), n('width'), n('height'), n('rx'));
        break;
      case 'line':
        p.moveTo(n('x1'), n('y1'));
        p.lineTo(n('x2'), n('y2'));
        break;
      default:
        throw Error('Unsupported local symbol ' + key);
    }
    data += p.toSVGString();
  }
  paths.set(key, data);
  return data;
}
export function geometry(key: SymbolName, size: number) {
  const points: NonNullable<Pptx.ShapeProps['points']> = [];
  const tokens = normalize(key).match(/[A-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)!;
  let i = 0;
  const read = () => {
    const v = (Number(tokens[i++]) * size) / 24;
    if (!Number.isFinite(v)) throw Error('Invalid local path');
    return v;
  };
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === 'M' || cmd === 'L') points.push({ x: read(), y: read(), moveTo: cmd === 'M' });
    else if (cmd === 'Z') points.push({ close: true });
    else if (cmd === 'Q') {
      const x1 = read(),
        y1 = read();
      points.push({ x: read(), y: read(), curve: { type: 'quadratic', x1, y1 } });
    } else if (cmd === 'C') {
      const x1 = read(),
        y1 = read(),
        x2 = read(),
        y2 = read();
      points.push({ x: read(), y: read(), curve: { type: 'cubic', x1, y1, x2, y2 } });
    } else throw Error('Unsupported local path ' + cmd);
  }
  return points;
}
