import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import sharp from 'sharp';
import type { ImageProcessingConfig } from '@/types/image-gen';
import { getDisclaimerText, type DisclaimerConfig } from '../disclaimer';

const tags = new Set(
  'svg g defs title desc path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop clipPath marker mask filter feDropShadow feGaussianBlur'.split(
    ' ',
  ),
);
const attributes = new Set(
  'id viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy d points transform opacity fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing word-spacing textLength lengthAdjust offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clip-rule clipPathUnits preserveAspectRatio version vector-effect color display visibility marker-start marker-mid marker-end orient markerUnits refX refY markerWidth markerHeight mask maskUnits maskContentUnits mask-type filter filterUnits primitiveUnits stdDeviation flood-color flood-opacity color-interpolation-filters in result overflow'.split(
    ' ',
  ),
);

// Messages are sent to Operations, usage metadata and the corrective prompt.
// Never interpolate XML values, parser messages or arbitrary provider text.
export class SvgValidationError extends Error {
  constructor(
    readonly rule: string,
    reason: string,
    readonly retryable = true,
  ) {
    super('Invalid or unsupported editable SVG. ' + reason);
  }
}
function invalid(rule: string, reason: string, retryable = true): never {
  throw new SvgValidationError(rule, reason, retryable);
}

const presentation = new Set(
  'fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color display visibility font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing word-spacing stop-color stop-opacity clip-path clip-rule vector-effect marker-start marker-mid marker-end mask mask-type filter flood-color flood-opacity color-interpolation-filters overflow'.split(
    ' ',
  ),
);
const referenceTypes = new Map([
  ['fill', ['linearGradient', 'radialGradient']],
  ['stroke', ['linearGradient', 'radialGradient']],
  ['clip-path', ['clipPath']],
  ['mask', ['mask']],
  ['filter', ['filter']],
  ...['marker-start', 'marker-mid', 'marker-end'].map((key): [string, string[]] => [key, ['marker']]),
]);

function checkValue(key: string, value: string) {
  if (
    /[\\;{}@<>]|\/\*|:|[\u0000-\u001f]/.test(value) ||
    (/url\s*\(/i.test(value) && (!referenceTypes.has(key) || !/^url\(#[\w.-]+\)$/.test(value)))
  )
    invalid('unsafe_value', 'Use only local SVG references and plain attribute values.', false);
}

function declarations(text: string) {
  return text
    .split(';')
    .filter((item) => item.trim())
    .map((item) => {
      const pos = item.indexOf(':');
      const key = item.slice(0, pos).trim();
      const value = item.slice(pos + 1).trim();
      if (pos < 1 || !value || !presentation.has(key) || value.includes('!'))
        invalid('style_property', 'Use supported presentation attributes instead of CSS declarations.');
      checkValue(key, value);
      return { key, value };
    });
}

// Flatten simple class rules only. No stylesheet, selector engine or CSS imports
// survive in the output. Presentation attributes < classes < inline styles.
function classRules(root: Element) {
  // Apply the depth and count limits before any recursive DOM lookup.
  const styles: Element[] = [];
  let count = 0;
  function collect(el: Element, depth: number) {
    if (++count > 20000 || depth > 48)
      invalid('complexity', 'Reduce the number of shapes or nested groups.', false);
    if (el.tagName === 'style') styles.push(el);
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) collect(child as Element, depth + 1);
    }
  }
  collect(root, 0);
  const rules: { names: string[]; props: ReturnType<typeof declarations> }[] = [];
  let size = 0;
  for (const el of styles) {
    const text = el.textContent ?? '';
    size += text.length;
    if (size > 32768) invalid('css_limit', 'Too much styling. Simplify the image.', false);
    if (
      Array.from(el.childNodes).some((n) => ![3, 4, 8].includes(n.nodeType)) ||
      Array.from(el.attributes).some((a) => a.name !== 'type' || a.value !== 'text/css') ||
      !text.trim() ||
      /[@\\]|\/\*/.test(text)
    )
      invalid('stylesheet', 'Replace the stylesheet with inline presentation attributes.');
    let rest = text.trim();
    while (rest) {
      const rule = /^([^{}]+)\{([^{}]+)\}/.exec(rest);
      if (!rule || rules.length >= 128) invalid('stylesheet', 'Use simple class rules or inline attributes.');
      const names = rule[1].split(',').map((s) => s.trim());
      if (names.length > 16 || names.some((name) => !/^\.[\w-]+$/.test(name)))
        invalid('selector', 'Replace complex CSS selectors with inline presentation attributes.');
      rules.push({ names: names.map((n) => n.slice(1)), props: declarations(rule[2]) });
      rest = rest.slice(rule[0].length).trimStart();
    }
    el.parentNode!.removeChild(el);
  }
  return rules;
}

function checkFilter(el: Element) {
  const nodes = Array.from(el.childNodes).filter((n) => n.nodeType === 1) as Element[];
  if (nodes.length !== 1 || !/^(feDropShadow|feGaussianBlur)$/.test(nodes[0].tagName))
    invalid('filter', 'Use one feDropShadow or feGaussianBlur per filter.');
  if (el.getAttribute('primitiveUnits') && el.getAttribute('primitiveUnits') !== 'userSpaceOnUse')
    invalid('filter_units', 'Use userSpaceOnUse for filter primitives.');
  for (const k of ['x', 'y', 'width', 'height']) {
    const raw = el.getAttribute(k);
    if (!raw) continue;
    const fraction = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
    if (
      !Number.isFinite(fraction) ||
      Math.abs(fraction) > 3 ||
      (['width', 'height'].includes(k) && fraction <= 0)
    )
      invalid('filter_region', 'Use a small percentage filter region.');
  }
  const primitive = nodes[0];
  if (Array.from(primitive.childNodes).some((n) => n.nodeType === 1))
    invalid('primitive', 'Use a single shadow or blur without child elements.');
  const std = (primitive.getAttribute('stdDeviation') || '2').trim().split(/[,\s]+/);
  if (std.length > 2 || std.some((n) => !/^(?:\d+\.?\d*|\.\d+)$/.test(n) || Number(n) > 24))
    invalid('blur_radius', 'Use a blur radius of at most 24.');
  if (!['SourceGraphic', 'SourceAlpha', '', null].includes(primitive.getAttribute('in')))
    invalid('filter_input', 'Use SourceGraphic or SourceAlpha for the shadow.');
}

export type TextRequirements = { required: boolean; labels: string[] };

export function svgTextRequirements(request: string): TextRequirements {
  if (/\b(?:without|no|exclude)\s+(?:any\s+)?(?:text|labels?|lettering)\b/i.test(request))
    return { required: false, labels: [] };
  const required =
    /\b(?:editable|selectable|live|real|native|unoutlined)\s+(?:svg\s+)?(?:labels?|text|titles?|headings?|captions?|words?|typography|lettering)\b|\b(?:text|labels?|titles?|headings?|captions?)\b.{0,36}\b(?:editable|selectable)\b/i.test(
      request,
    );
  const labels =
    required || /\b(?:label(?:led|ed|s)?|caption|title|says?|reads?|text|write|headline)\b/i.test(request)
      ? [...request.matchAll(/["“]([^"”\n]{1,160})["”]/g)].map((m) => m[1])
      : [];
  return { required: required || labels.length > 0, labels: [...new Set(labels)] };
}

export function svgInstructions(requirements: TextRequirements, correction?: SvgValidationError) {
  return (
    '\nProduce one self-contained editable SVG with a positive viewBox, static paths, groups, shapes and text. Use inline presentation attributes, unique IDs and local definitions. Keep the SVG under 5 MiB. Avoid stylesheets, filters, scripts, use elements, raster images, links and external resources.' +
    (requirements.required
      ? ' Preserve all requested lettering as visible editable SVG text or tspan nodes. Do not outline text.'
      : '') +
    (correction
      ? '\nCorrect the previous SVG validation failure. ' +
        correction.message +
        ' Preserve the original layout and labels. Use simple flat vector paths for all artwork and arrows. Omit all optional effects including shadows and filters even when requested. No embedded bitmap layers. Keep the file compact.'
      : '')
  );
}

const normalizeText = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim();

// Compare against the same scene with the relevant text made transparent.
// This excludes off-canvas, invisible, fully covered and definition-only text.
async function verifyDrawing(root: Element, text: Element[], requirements?: TextRequirements) {
  const serialize = () => {
    const bytes = Buffer.from(new XMLSerializer().serializeToString(root));
    if (bytes.length > 5 * 1024 * 1024) invalid('size', 'Simplify the SVG to fit 5 MiB.', false);
    return bytes;
  };
  const paint = (bytes: Buffer) =>
    sharp(bytes, { limitInputPixels: 36000000, failOn: 'warning' })
      .ensureAlpha()
      .raw()
      .toBuffer()
      .catch(() => invalid('render', 'Simplify paths and remove optional effects.'));
  const bytes = serialize();
  const pixels = await paint(bytes);
  let visible = false;
  for (let i = 3; i < pixels.length; i += 4)
    if (pixels[i] > 0) {
      visible = true;
      break;
    }
  if (!visible) invalid('blank', 'Draw visible content inside the viewBox before adding a watermark.');
  const groups = new Map<string, Element[]>();
  if (requirements?.required) {
    const labels = requirements.labels.length ? requirements.labels : [''];
    if (labels.length > 24)
      invalid('label_limit', 'Use at most 24 distinct independently checked text labels.', false);
    const values = text.map((el) => normalizeText(el.textContent || ''));
    for (const label of labels) {
      const wanted = normalizeText(label);
      const indices = values.flatMap((value, i) => (value && value.includes(wanted) ? [i] : []));
      // A visible sibling must not make a hidden tspan count as a visible label.
      const ancestors = new Set<Node>();
      if (wanted)
        for (const i of indices) {
          let parent = text[i].parentNode;
          while (parent) {
            ancestors.add(parent);
            parent = parent.parentNode;
          }
        }
      const targets = indices.filter((i) => !ancestors.has(text[i]));
      const matches = targets.map((i) => text[i]);
      if (!matches.length)
        invalid(
          'missing_text',
          'Keep all requested labels in editable text or tspan elements. Do not outline lettering.',
        );
      groups.set(targets.join(','), matches);
    }
    for (const matches of groups.values()) {
      // librsvg can ignore opacity on individual tspans. Override visibility
      // on descendants too while preserving text layout and sibling positions.
      const nodes = new Set(matches);
      for (const el of matches)
        for (const child of Array.from(el.getElementsByTagName('tspan'))) nodes.add(child);
      const before = Array.from(
        nodes,
        (el) => [el, el.hasAttribute('visibility') ? el.getAttribute('visibility') : null] as const,
      );
      for (const el of nodes) el.setAttribute('visibility', 'hidden');
      const hidden = await paint(serialize());
      for (const [el, value] of before) {
        if (value === null) el.removeAttribute('visibility');
        else el.setAttribute('visibility', value);
      }
      if (hidden.equals(pixels))
        invalid('invisible_text', 'Make each requested editable label visible and inside the viewBox.');
    }
  }
  return { bytes, pixels };
}

// Parse and rebuild a bounded subset. No scripts, links, foreign elements,
// embedded files, active stylesheets, animation or recursive reuse.
export async function processSvg(
  input: Buffer,
  options: ImageProcessingConfig,
  disclaimer?: DisclaimerConfig | null,
  requirements?: TextRequirements,
  stored = false,
) {
  if (!input.length || input.length > 5 * 1024 * 1024)
    invalid('size', 'SVG must be between 1 byte and 5 MiB.', input.length > 0);
  const xml = input
    .toString('utf8')
    .replace(/^\uFEFF?\s*<\?xml\s+[^?]*\?>/i, '')
    .trim();
  if (/<!DOCTYPE|<!ENTITY|<\?|[\u0000\uFFFD]/i.test(xml))
    invalid('xml_content', 'Remove document types, entities and processing instructions.', false);
  const malformed = () => invalid('xml', 'Return well-formed XML with quoted attributes and escaped text.');
  if (!xml) invalid('empty', 'Return a nonempty SVG image.');
  const doc = new DOMParser({
    errorHandler: { warning: malformed, error: malformed, fatalError: malformed },
  }).parseFromString(xml, 'image/svg+xml');
  const root = doc?.documentElement;
  if (
    !root ||
    root.tagName !== 'svg' ||
    Array.from(doc.childNodes).filter((n) => n.nodeType === 1).length !== 1
  )
    invalid('root', 'Return a single SVG root element.');
  const rules = classRules(root);
  const ids = new Map<string, string>();
  const refs: { key: string; target: string }[] = [];
  const ns = 'http://www.w3.org/2000/svg';
  const text: Element[] = [];
  let shapes = 0,
    effects = 0,
    expanded = 0;
  function visit(el: Element, depth: number, definition = false) {
    const tag = el.tagName;
    if (!tags.has(tag) || (depth && tag === 'svg')) {
      const active = /^(script|foreignObject|image|a|iframe|animate|set|use)$/i.test(tag);
      const known =
        /^(script|foreignObject|image|a|iframe|animate|set|use|svg|symbol|pattern|textPath|switch|metadata|feOffset|feFlood|feMerge|feBlend|feComposite|feColorMatrix)$/;
      invalid(
        'element',
        'Unsupported element ' +
          (known.test(tag) ? tag : 'in SVG') +
          '. Replace it with static paths and text.',
        !active,
      );
    }
    if (tag === 'filter') checkFilter(el);
    if (tag === 'marker') {
      for (const key of ['markerWidth', 'markerHeight']) {
        if (!el.hasAttribute(key)) continue;
        const n = Number(el.getAttribute(key));
        if (!(n > 0 && n <= 512)) invalid('marker_size', 'Use marker sizes between 0 and 512.');
      }
    }
    if (tag.startsWith('fe') && el.parentNode?.nodeName !== 'filter')
      invalid('primitive', 'Keep shadow primitives inside a filter.');
    definition ||= /^(defs|marker|mask|clipPath|filter|linearGradient|radialGradient|title|desc)$/.test(tag);
    if (!definition && /^(path|rect|circle|ellipse|line|polygon|polyline|text)$/.test(tag)) shapes++;
    if (!definition && (tag === 'text' || tag === 'tspan')) text.push(el);
    const classes = new Set((el.getAttribute('class') || '').split(/\s+/));
    const inline = el.getAttribute('style');
    el.removeAttribute('style');
    function apply(props: ReturnType<typeof declarations>) {
      for (const { key, value } of props) {
        expanded += key.length + value.length;
        if (expanded > 5 * 1024 * 1024) invalid('css_limit', 'Too many repeated styles.', false);
        el.setAttribute(key, value);
      }
    }
    for (const rule of rules) if (rule.names.some((n) => classes.has(n))) apply(rule.props);
    if (inline) apply(declarations(inline));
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
      if (!attributes.has(name)) {
        const blocked = /^(on|href|xlink:|xmlns|xml:base)/i.test(name);
        const known =
          /^(href|xlink:href|onload|onclick|transform-origin|paint-order|shape-rendering|text-rendering|baseline-shift|filterRes|font|stroke-alignment)$/;
        invalid(
          'attribute',
          'Remove unsupported ' + (known.test(name) ? name + ' ' : '') + 'attribute on ' + tag + '.',
          !blocked,
        );
      }
      checkValue(name, value);
      if (name === 'id') {
        if (!/^[\w.-]+$/.test(value) || ids.has(value))
          invalid('id', 'Use unique, simple IDs for SVG definitions.');
        ids.set(value, tag);
      }
      if (value.startsWith('url(')) {
        if (name !== 'fill' && name !== 'stroke') {
          if (definition) invalid('nested_reference', 'Do not nest markers, masks, clips or filters.');
          if (['filter', 'mask'].includes(name) && ++effects > 64)
            invalid('effect_limit', 'Use fewer masks and shadows.', false);
        }
        refs.push({ key: name, target: value.slice(5, -1) });
      } else if (referenceTypes.has(name) && !['fill', 'stroke'].includes(name) && value !== 'none') {
        invalid('reference', 'Use a local definition for ' + name + '.');
      }
    }
    if (tag === 'tspan' && el.hasAttribute('opacity') && Number.parseFloat(el.getAttribute('opacity')!) === 0)
      el.setAttribute('visibility', 'hidden');
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) visit(child as Element, depth + 1, definition);
      else if (child.nodeType === 8) el.removeChild(child);
      else if (child.nodeType !== 3) invalid('node', 'Use plain text and static SVG elements.');
    }
  }
  visit(root, 0);
  for (const { key, target } of refs) {
    if (!referenceTypes.get(key)?.includes(ids.get(target) ?? ''))
      invalid('reference', 'Missing or incorrect local definition for ' + key + '.');
  }
  if (!shapes) invalid('empty', 'Include visible shapes or text outside definitions.');
  root.setAttribute('xmlns', ns);
  const vb = root.hasAttribute('viewBox')
    ? root
        .getAttribute('viewBox')!
        .trim()
        .split(/[,\s]+/)
        .map(Number)
    : [0, 0, ...['width', 'height'].map((k) => Number(root.getAttribute(k)?.replace(/px$/, '')))];
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n) || Math.abs(n) > 1e6) || vb[2] < 1 || vb[3] < 1)
    invalid('viewBox', 'Use four finite viewBox numbers with positive width and height.');
  const [left, top, originalWidth, originalHeight] = vb;
  // Generated files retain the provider viewBox even if the saved pixel size was reduced.
  const storedDimension = stored
    ? Math.max(Number(root.getAttribute('width')), Number(root.getAttribute('height')))
    : 0;
  const limit = storedDimension > 0 ? Math.min(storedDimension, options.maxDimension) : options.maxDimension;
  const scale = Math.min(1, limit / Math.max(originalWidth, originalHeight));
  const width = Math.round(originalWidth * scale),
    height = Math.round(originalHeight * scale);
  if (width < 1 || height < 1 || width * height > 36000000)
    invalid('dimensions', 'Use positive dimensions within the pixel limit.');
  root.setAttribute('viewBox', vb.join(' '));
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  const original = await verifyDrawing(root, text, requirements);
  const watermark = disclaimer?.enabled && disclaimer.imageWatermark.enabled;
  if (watermark) {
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
  const main = watermark ? Buffer.from(new XMLSerializer().serializeToString(root)) : original.bytes;
  if (main.length > 5 * 1024 * 1024) invalid('size', 'Simplify the SVG to fit 5 MiB.', false);
  const raster = await (
    watermark
      ? sharp(main, { limitInputPixels: 36000000, failOn: 'warning' })
      : sharp(original.pixels, { raw: { width, height, channels: 4 } })
  )
    .png()
    .toBuffer()
    .catch(() => invalid('render', 'Simplify paths and remove optional effects.'));
  const thumbnail = options.generateThumbnail
    ? await sharp(raster)
        .resize(options.thumbnailSize, options.thumbnailSize, { fit: 'inside', withoutEnlargement: true })
        .webp()
        .toBuffer()
    : undefined;
  return {
    main,
    raster,
    textChecked: Boolean(requirements?.required),
    thumbnail,
    metadata: { width, height, originalWidth, originalHeight, sizeBytes: main.length, format: 'svg' },
  };
}

// Only re-render the validated, self-contained subset. Never pass arbitrary
// uploaded XML directly to a renderer or a vision model.
export async function svgPng(bytes: Buffer, maxDimension = 2048) {
  return (
    await processSvg(
      bytes,
      { format: 'png', quality: 100, maxDimension, generateThumbnail: false, thumbnailSize: 400 },
      null,
      undefined,
      true,
    )
  ).raster;
}
