import type { Frame } from './storyboard';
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

export function finishNative(buffer: Buffer, assets: Asset[][], frames: Frame[]) {
  if (!assets.some((a) => a.length) && !frames.some((f) => f.diagram)) return buffer;
  const zip = new AdmZip(buffer);
  const types = parse(zip, '[Content_Types].xml');
  const svgType = types.createElementNS(types.documentElement.namespaceURI, 'Default');
  svgType.setAttribute('Extension', 'svg');
  svgType.setAttribute('ContentType', 'image/svg+xml');
  if (!children(types, 'Default').some((e) => e.getAttribute('Extension') === 'svg'))
    types.documentElement.appendChild(svgType);
  write(zip, '[Content_Types].xml', types);
  assets.forEach((list, index) => {
    const diagram = frames[index].diagram;
    if (!list.length && !diagram) return;
    const path = 'ppt/slides/slide' + (index + 1) + '.xml',
      relPath = 'ppt/slides/_rels/slide' + (index + 1) + '.xml.rels';
    const doc = parse(zip, path),
      rel = parse(zip, relPath);
    function make(ns: string, tag: string, attrs: Record<string, number | string> = {}) {
      const el = doc.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
      return el;
    }
    const tree = children(doc, 'p:spTree')[0];
    const originals = children(tree, 'p:cNvPr');
    const named = (name: string) =>
      originals.find((el) => el.getAttribute('name') === name)?.parentNode?.parentNode as Element | undefined;
    let serial = Math.max(...originals.map((el) => attr(el, 'id'))) + 1;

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
  return zip.toBuffer();
}
