import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import sharp from 'sharp';
import type { ImageProcessingConfig } from '@/types/image-gen';
import { getDisclaimerText, type DisclaimerConfig } from '../disclaimer';

const tags = new Set(
  'svg g defs title desc path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop clipPath'.split(
    ' ',
  ),
);
const attributes = new Set(
  'id viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy d points transform opacity fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing word-spacing textLength lengthAdjust offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clip-rule clipPathUnits preserveAspectRatio version vector-effect color display visibility'.split(
    ' ',
  ),
);
const invalid = (): never => {
  throw Error('Invalid or unsupported editable SVG. Request static shapes, paths and text only.');
};

// Parse and rebuild a bounded subset. No scripts, links, foreign elements,
// embedded files, CSS rules, filters, animation or recursive reuse.
export async function processSvg(
  input: Buffer,
  options: ImageProcessingConfig,
  disclaimer?: DisclaimerConfig | null,
) {
  if (!input.length || input.length > 5 * 1024 * 1024) invalid();
  const xml = input
    .toString('utf8')
    .replace(/^\uFEFF?\s*<\?xml\s+[^?]*\?>/i, '')
    .trim();
  if (/<!DOCTYPE|<!ENTITY|<\?|[\u0000\uFFFD]/i.test(xml)) invalid();
  const doc = new DOMParser({
    errorHandler: { warning: invalid, error: invalid, fatalError: invalid },
  }).parseFromString(xml, 'image/svg+xml');
  const root = doc.documentElement;
  if (
    !root ||
    root.tagName !== 'svg' ||
    Array.from(doc.childNodes).filter((n) => n.nodeType === 1).length !== 1
  )
    invalid();
  const ns = 'http://www.w3.org/2000/svg';
  let count = 0,
    shapes = 0;
  function visit(el: Element, depth: number) {
    if (++count > 20000 || depth > 48 || !tags.has(el.tagName) || (depth && el.tagName === 'svg')) invalid();
    if (/^(path|rect|circle|ellipse|line|polygon|polyline|text)$/.test(el.tagName)) shapes++;
    function set(key: string, value: string) {
      if (!attributes.has(key) || /[\\;{}@<>]|\/\*|:/.test(value)) invalid();
      if (/url/i.test(value) && !/^url\(#[\w.-]+\)$/.test(value)) invalid();
      if (key === 'id' && !/^[\w.-]+$/.test(value)) invalid();
      el.setAttribute(key, value);
    }
    for (const { name, value } of Array.from(el.attributes)) {
      if (name === 'xmlns' && value === ns && !depth) continue;
      if (
        name === 'xmlns:xlink' ||
        name === 'class' ||
        name.startsWith('data-') ||
        name.startsWith('aria-') ||
        name === 'role'
      ) {
        el.removeAttribute(name);
        continue;
      }
      if (name === 'xml:space' && value === 'preserve') continue;
      if (name === 'style') {
        el.removeAttribute(name);
        for (const rule of value.split(';').filter((s) => s.trim())) {
          const split = rule.indexOf(':');
          if (split < 1) invalid();
          set(rule.slice(0, split).trim(), rule.slice(split + 1).trim());
        }
      } else set(name, value);
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) visit(child as Element, depth + 1);
      else if (child.nodeType === 8) el.removeChild(child);
      else if (child.nodeType !== 3) invalid();
    }
  }
  visit(root, 0);
  if (!shapes) invalid();
  root.setAttribute('xmlns', ns);
  const vb = root.hasAttribute('viewBox')
    ? root
        .getAttribute('viewBox')!
        .trim()
        .split(/[,\s]+/)
        .map(Number)
    : [0, 0, ...['width', 'height'].map((k) => Number(root.getAttribute(k)?.replace(/px$/, '')))];
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n) || Math.abs(n) > 1e6) || vb[2] < 1 || vb[3] < 1)
    invalid();
  const [left, top, originalWidth, originalHeight] = vb;
  const scale = Math.min(1, options.maxDimension / Math.max(originalWidth, originalHeight));
  const width = Math.round(originalWidth * scale),
    height = Math.round(originalHeight * scale);
  if (width < 1 || height < 1 || width * height > 36000000) invalid();
  root.setAttribute('viewBox', vb.join(' '));
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  if (disclaimer?.enabled && disclaimer.imageWatermark.enabled) {
    const mark = doc.createElementNS(ns, 'text');
    const { position, opacity } = disclaimer.imageWatermark;
    const right = /right/i.test(position);
    const size = disclaimer.fontSize / scale;
    mark.setAttribute('x', String(left + (right ? originalWidth - 10 : 10)));
    mark.setAttribute('y', String(top + (/bottom/i.test(position) ? originalHeight - 10 : size + 10)));
    mark.setAttribute('text-anchor', right ? 'end' : 'start');
    mark.setAttribute('font-size', String(size));
    mark.setAttribute('opacity', String(opacity));
    mark.setAttribute('fill', /^#[a-f0-9]{3,8}$/i.test(disclaimer.color) ? disclaimer.color : '#555');
    mark.appendChild(doc.createTextNode(getDisclaimerText(disclaimer, width, height)));
    root.appendChild(mark);
  }
  const main = Buffer.from(new XMLSerializer().serializeToString(root));
  const raster = await sharp(main, { limitInputPixels: 36000000, failOn: 'warning' }).png().toBuffer();
  const thumbnail = options.generateThumbnail
    ? await sharp(raster)
        .resize(options.thumbnailSize, options.thumbnailSize, { fit: 'inside', withoutEnlargement: true })
        .webp()
        .toBuffer()
    : undefined;
  return {
    main,
    thumbnail,
    metadata: { width, height, originalWidth, originalHeight, sizeBytes: main.length, format: 'svg' },
  };
}
