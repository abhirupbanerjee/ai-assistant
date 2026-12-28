import { posix } from 'node:path';
import type { Frame, Story } from './storyboard';
import { deckColors } from './palette';
import { connectorGeometry } from './routing';
import AdmZip from 'adm-zip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { Asset } from './composition';

// Only process packages created by this renderer. Add native groups and
// connection-site references unavailable on the PptxGenJS public API.
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SVG = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
const parse = (zip: AdmZip, path: string) =>
  new DOMParser().parseFromString(zip.readAsText(path), 'application/xml');
const write = (zip: AdmZip, path: string, doc: Document) =>
  zip.updateFile(path, Buffer.from(new XMLSerializer().serializeToString(doc)));
const children = (node: Element | Document, tag: string) => Array.from(node.getElementsByTagName(tag));
const attr = (e: Element, name: string) => Number(e.getAttribute(name));

export function finishNative(buffer: Buffer, assets: Asset[][], frames: Frame[], story?: Story) {
  const charts = frames.map((f) =>
    f.chartData ? [f.chartData] : (f.exhibit?.blocks.filter((b) => b.kind === 'chart') ?? []),
  );
  const zero = charts.some((list) => list.some((c) => c.series.some((s) => s.values.includes(0))));
  let changed = zero;
  const zip = new AdmZip(buffer);
  // Match PowerPoint's theme swatches and link colors to the rendered deck,
  // including shapes the user adds after downloading.
  const colors = story && !story.legacyStyle ? deckColors(story) : undefined;
  if (colors) {
    const { series, accent } = colors;
    const path = 'ppt/theme/theme1.xml';
    const theme = parse(zip, path);
    const scheme = children(theme, 'a:clrScheme')[0];
    for (const [i, slot] of ['accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink'].entries()) {
      const color = children(children(scheme, 'a:' + slot)[0], 'a:srgbClr')[0];
      color.setAttribute('val', i < 6 ? series[i % series.length] : accent);
    }
    write(zip, path, theme);
    changed = true;
  }
  // PptxGenJS 4 writes numeric zero as an empty <v/> in the embedded
  // workbook. Restore only planned zeros in this writer's active sheet.
  const related = (source: string, id: string) => {
    const rels = parse(zip, posix.join(posix.dirname(source), '_rels', posix.basename(source) + '.rels'));
    const target = children(rels, 'Relationship')
      .find((el) => el.getAttribute('Id') === id)
      ?.getAttribute('Target');
    if (!target) throw Error('Missing chart relationship.');
    return posix.resolve('/', posix.dirname(source), target).slice(1);
  };
  if (zero || colors?.soft)
    charts.forEach((list, i) =>
      list.forEach((chart, j) => {
        const hasZero = chart.series.some((s) => s.values.includes(0));
        const multiLine = colors?.soft && chart.chartType === 'line' && chart.series.length > 1;
        if (!hasZero && !multiLine) return;
        const slide = 'ppt/slides/slide' + (i + 1) + '.xml';
        const path = related(slide, children(parse(zip, slide), 'c:chart')[j].getAttribute('r:id')!);
        const chartXml = parse(zip, path);
        if (multiLine) {
          // PptxGenJS shares one marker option across the chart. Set each
          // native series separately so the legend follows the same marks.
          const marks = ['circle', 'diamond', 'square', 'triangle'];
          const patterns = ['solid', 'dash', 'dashDot', 'lgDash'];
          children(chartXml, 'c:ser').forEach((ser, index) => {
            children(ser, 'c:symbol')[0]?.setAttribute('val', marks[index % marks.length]);
            const pattern = patterns[Math.floor(index / marks.length) % patterns.length];
            children(ser, 'a:prstDash')[0]?.setAttribute('val', pattern);
          });
          write(zip, path, chartXml);
        }
        if (!hasZero) return;
        const workbook = related(path, children(chartXml, 'c:externalData')[0].getAttribute('r:id')!);
        const book = new AdmZip(zip.readFile(workbook)!);
        const sheet = 'xl/worksheets/sheet1.xml',
          doc = parse(book, sheet);
        const rows = children(doc, 'row');
        chart.series.forEach((s, col) =>
          s.values.forEach((number, row) => {
            if (number !== 0) return;
            const cell = children(rows[row + 1], 'c')[col + 1];
            const value = children(cell, 'v')[0];
            if (value && value.textContent === '') value.textContent = '0';
          }),
        );
        write(book, sheet, doc);
        zip.updateFile(workbook, book.toBuffer());
      }),
    );
  if (assets.some((list) => list.length)) {
    const types = parse(zip, '[Content_Types].xml');
    const svgType = types.createElementNS(types.documentElement.namespaceURI, 'Default');
    svgType.setAttribute('Extension', 'svg');
    svgType.setAttribute('ContentType', 'image/svg+xml');
    if (!children(types, 'Default').some((e) => e.getAttribute('Extension') === 'svg'))
      types.documentElement.appendChild(svgType);
    write(zip, '[Content_Types].xml', types);
  }
  // Single-visual fallback frames use the compact 10-inch coordinate system.
  // A deck authored entirely as exhibits may have a 13 1/3-inch canvas.
  const slideWidth = attr(children(parse(zip,'ppt/presentation.xml'),'p:sldSz')[0],'cx');
  const factor = slideWidth / 9144000;
  assets.forEach((list, index) => {
    const diagram = frames[index].diagram;
    const path = 'ppt/slides/slide' + (index + 1) + '.xml',
      relPath = 'ppt/slides/_rels/slide' + (index + 1) + '.xml.rels';
    const doc = parse(zip, path);
    const tree = children(doc, 'p:spTree')[0];
    const originals = children(tree, 'p:cNvPr');
    // PptxGenJS can reuse a table ID for another object on the same slide.
    // Resolve collisions before assigning groups and binding connectors by name.
    const idsInUse = new Set<number>();
    let serial = Math.max(0, ...originals.map((el) => attr(el, 'id'))) + 1;
    let repaired = false;
    const mode = frames[index].workflowFallback;
    if (factor > 1 && mode && mode !== 'native') {
      const scale = (tag:string, keys:string[]) => {
        for (const el of children(tree,tag)) for (const key of keys) {
          if (el.hasAttribute(key)) el.setAttribute(key,String(Math.round(attr(el,key)*factor)));
        }
      };
      scale('a:off',['x','y']);
      scale('a:ext',['cx','cy']);
      scale('a:gridCol',['w']);
      scale('a:tr',['h']);
      scale('a:tcPr',['marL','marR','marT','marB']);
      for (const tag of ['a:rPr','a:defRPr','a:endParaRPr']) scale(tag,['sz']);
      repaired = true;
    }
    for (const el of originals) {
      const id = attr(el, 'id');
      if (idsInUse.has(id)) {
        el.setAttribute('id', String(serial++));
        repaired = true;
      } else idsInUse.add(id);
    }
    if (!list.length && !diagram) {
      if (repaired) {
        write(zip, path, doc);
        changed = true;
      }
      return;
    }
    changed = true;
    const rel = parse(zip, relPath);
    function make(ns: string, tag: string, attrs: Record<string, number | string> = {}) {
      const el = doc.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
      return el;
    }
    const registry = new Map<string, Element>();
    for (const el of originals) {
      const name = el.getAttribute('name');
      if (!name) continue;
      if (registry.has(name) && frames[index].exhibit) throw Error('Duplicate export object ' + name);
      registry.set(name, el.parentNode!.parentNode as Element);
    }
    const named = (name: string) => registry.get(name);

    list.forEach(({ name, svg }, i) => {
      const image = named(name);
      if (!image) throw Error('Missing diagram icon ' + name);
      const tag = 'symbol' + index + '_' + i;
      zip.addFile('ppt/media/' + tag + '.svg', Buffer.from(svg));
      const link = rel.createElementNS(rel.documentElement.namespaceURI, 'Relationship');
      link.setAttribute('Id', tag);
      link.setAttribute('Type', R + '/image');
      link.setAttribute('Target', '../media/' + tag + '.svg');
      rel.documentElement.appendChild(link);
      const blip = children(image, 'a:blip')[0];
      const ext = make(A, 'a:ext', { uri: '{96DAC541-7B7A-43D3-8B79-37D633B846F1}' });
      const vector = make(SVG, 'asvg:svgBlip');
      vector.setAttributeNS(R, 'r:embed', tag);
      ext.appendChild(vector);
      blip.appendChild(make(A, 'a:extLst')).appendChild(ext);
    });
    const ids = new Map<string, number>();
    const emu = (n: number) => Math.round(n * 914400);
    for (const [name, b] of diagram?.groups ?? []) {
      const parts = diagram!.parts.filter((p) => p.group === name).map((p) => named(p.name)!);
      const group = make(P, 'p:grpSp'),
        nv = make(P, 'p:nvGrpSpPr');
      ids.set(name, serial);
      nv.appendChild(make(P, 'p:cNvPr', { id: serial++, name }));
      nv.appendChild(make(P, 'p:cNvGrpSpPr'));
      nv.appendChild(make(P, 'p:nvPr'));
      group.appendChild(nv);
      const tr = make(A, 'a:xfrm');
      for (const key of ['off', 'ext', 'chOff', 'chExt'])
        tr.appendChild(
          make(
            A,
            'a:' + key,
            key.toLowerCase().endsWith('off') ? { x: emu(b.x), y: emu(b.y) } : { cx: emu(b.w), cy: emu(b.h) },
          ),
        );
      group.appendChild(make(P, 'p:grpSpPr')).appendChild(tr);
      tree.insertBefore(group, parts[0]);
      parts.forEach((p) => group.appendChild(p));
    }
    for (const w of diagram?.wires ?? []) {
      const edge = named(w.name)!;
      const conn = make(P, 'p:cxnSp'),
        props = make(P, 'p:nvCxnSpPr');
      props.appendChild(children(edge, 'p:cNvPr')[0]);
      const connections = make(P, 'p:cNvCxnSpPr');
      connections.appendChild(make(A, 'a:stCxn', { id: ids.get('Step ' + w.from)!, idx: w.start }));
      connections.appendChild(make(A, 'a:endCxn', { id: ids.get('Step ' + w.to)!, idx: w.end }));
      props.appendChild(connections);
      props.appendChild(make(P, 'p:nvPr'));
      conn.appendChild(props);
      const style = children(edge, 'p:spPr')[0],
        geo = connectorGeometry(w);
      const tr = make(A, 'a:xfrm', { rot: geo.rotate, flipH: +geo.flipH, flipV: +geo.flipV });
      tr.appendChild(make(A, 'a:off', { x: emu(geo.x), y: emu(geo.y) }));
      tr.appendChild(make(A, 'a:ext', { cx: emu(geo.w), cy: emu(geo.h) }));
      style.replaceChild(tr, children(style, 'a:xfrm')[0]);
      const geom = make(A, 'a:prstGeom', { prst: geo.preset }),
        av = make(A, 'a:avLst');
      geo.adj.forEach((v, k) => av.appendChild(make(A, 'a:gd', { name: 'adj' + (k + 1), fmla: 'val ' + v })));
      geom.appendChild(av);
      style.replaceChild(geom, children(style, 'a:prstGeom')[0]);
      conn.appendChild(style);
      tree.replaceChild(conn, edge);
    }
    write(zip, path, doc);
    write(zip, relPath, rel);
  });
  return changed ? zip.toBuffer() : buffer;
}
