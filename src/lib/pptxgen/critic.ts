import { captureRender } from './rendered-evidence';
import { dataNotice, noticeColor } from './data-warning';
import { capabilities } from './features';
import { inspectVisuals } from './visual-review';
import { inspectDiagram } from './diagram-review';
import { linksTo } from './slide-links';
import { posix } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { extractPdfPages, inspect } from '../artifact-preview/validation';
import { openPackage, readWorkbook } from '../projects/office';
import type { PresentationReview } from '@/types/pptx-gen';
import { styled } from './composition';
import type { Frame } from './storyboard';

const compact = (v: string) =>
  v
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u00ad\u200b]/gu, '');
const all = (e: Document | Element, key: string) => Array.from(e.getElementsByTagName(key));
const content = (node: Element) =>
  all(node, 'a:t')
    .map((t) => t.textContent ?? '')
    .join('');
export async function critique(bytes: Buffer, frames: Frame[], pdf?: Buffer): Promise<PresentationReview> {
  const issues: string[] = [],
    warnings: string[] = [];
  const zip = openPackage(bytes);
  const xml = (path: string) => new DOMParser().parseFromString(zip.readAsText(path), 'application/xml');
  const size = all(xml('ppt/presentation.xml'), 'p:sldSz')[0];
  const pt = (e: Element, key: string) => Number(e.getAttribute(key)) / 12700;
  const width = pt(size, 'cx'),
    height = pt(size, 'cy');
  const pages = pdf ? await extractPdfPages(pdf, true) : [];
  if (pdf) captureRender(bytes, pdf, pages);
  const count = all(xml('ppt/presentation.xml'), 'p:sldId').length;
  const active = all(xml('ppt/_rels/presentation.xml.rels'), 'Relationship');
  all(xml('ppt/presentation.xml'), 'p:sldId').forEach((s, i) => {
    const rel = active.find((v) => v.getAttribute('Id') === s.getAttribute('r:id'));
    if (
      rel?.getAttribute('Target') !== 'slides/slide' + (i + 1) + '.xml' ||
      !rel.getAttribute('Type')?.endsWith('/slide')
    )
      issues.push('Slide ' + (i + 1) + ' · Invalid active slide order.');
  });
  for (const folder of ['slides/slide', 'notesSlides/notesSlide']) {
    if (
      zip.getEntries().filter((e) => new RegExp('^ppt/' + folder + '[0-9]+[.]xml$').test(e.entryName))
        .length !== count
    )
      issues.push('Inactive or missing ' + folder + ' parts.');
  }
  if (count !== frames.length || (pdf && pages.length !== count)) issues.push('Slide count changed.');
  for (const [i, frame] of frames.entries()) {
    const prefix = 'Slide ' + (i + 1) + ' · ';
    const doc = xml('ppt/slides/slide' + (i + 1) + '.xml');
    if (frame.unverifiedData) {
      const warning = all(doc, 'p:sp').find(shape => compact(content(shape)) === compact(dataNotice));
      if (!warning || !all(warning, 'a:srgbClr').some(c =>
        [noticeColor(false), noticeColor(true)].includes(c.getAttribute('val') ?? '')) ||
        !all(warning, 'a:off').some(off => pt(off,'y') >= height * 0.88))
        issues.push(prefix + 'Missing red data warning in the footer.');
    }
    // Check every shape tree, including standalone tables and the unnamed root.
    const objectIds = all(doc, 'p:cNvPr').map((e) => Number(e.getAttribute('id')));
    if (
      objectIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
      new Set(objectIds).size !== objectIds.length
    )
      issues.push(prefix + 'Invalid or duplicate shape ID.');
    const relationships = all(xml('ppt/slides/_rels/slide' + (i + 1) + '.xml.rels'), 'Relationship');
    const target = (type: string) =>
      relationships.filter((r) => r.getAttribute('Type')?.endsWith('/' + type));
    const notes = 'notesSlide' + (i + 1) + '.xml';
    const layoutTarget = target('slideLayout')[0]?.getAttribute('Target');
    if (
      !layoutTarget ||
      !zip.getEntry(posix.resolve('/ppt/slides', layoutTarget).slice(1)) ||
      target('slideLayout').length !== 1
    )
      issues.push(prefix + 'Missing master layout.');
    const back = 'ppt/notesSlides/_rels/' + notes + '.rels';
    if (
      target('notesSlide').length !== 1 ||
      target('notesSlide')[0]?.getAttribute('Target') !== '../notesSlides/' + notes ||
      !zip.getEntry(back) ||
      !all(xml(back), 'Relationship').some(
        (r) =>
          r.getAttribute('Type')?.endsWith('/slide') &&
          r.getAttribute('Target') === '../slides/slide' + (i + 1) + '.xml',
      )
    )
      issues.push(prefix + 'Missing or stale source notes.');
    const used = new Set(all(doc, 'a:hlinkClick').map((h) => h.getAttribute('r:id')));
    if (
      target('slide').some(
        (r) =>
          !used.has(r.getAttribute('Id')) ||
          !Array.from({ length: count }, (_, j) => 'slide' + (j + 1) + '.xml').includes(
            r.getAttribute('Target') ?? '',
          ),
      )
    )
      issues.push(prefix + 'Inactive slide link.');
    if (frame.exhibit || frame.speakerNotes || frame.mermaid || frame.evidence) {
      const notesPath = 'ppt/notesSlides/' + notes;
      const note = zip.getEntry(notesPath) ? compact(content(xml(notesPath).documentElement)) : '';
      if ([frame.speakerNotes, frame.evidence, frame.mermaid].some((s) => s && !note.includes(compact(s))))
        issues.push(prefix + 'Missing source evidence in notes.');
      if (frame.exhibit && !frame.diagram) issues.push(prefix + 'Missing object plan for editability review.');
    }
    const page = pages[i],
      layout = page?.layout;
    const parts = all(doc, 'a:t').map((v) => v.textContent || '');
    const body = compact(parts.join(''));
    const visible = compact(page?.text ?? '');
    const expect = (v: string) => {
      const token = compact(v);
      if (token && (!body.includes(token) || (pdf && !visible.includes(token))))
        issues.push(prefix + 'Missing or clipped content: ' + v.slice(0, 60));
    };

    if (frame.workflowFallback === 'image' &&
        (!all(doc,'p:pic').some(pic => all(pic,'p:cNvPr')[0]?.getAttribute('name') === 'Generated diagram') ||
         (pdf && !layout?.images))) issues.push(prefix + 'Missing generated diagram.');
    if (frame.type === 'mermaid') {
      const pic = all(doc, 'p:pic').find(p => all(p, 'p:cNvPr')[0]?.getAttribute('name') === 'Mermaid diagram');
      for (const [tag, ext] of [['a:blip', '.png'], ['asvg:svgBlip', '.svg']]) {
        const id = pic && all(pic, tag)[0]?.getAttribute('r:embed');
        const file = target('image').find(rel => rel.getAttribute('Id') === id)?.getAttribute('Target');
        if (!file?.endsWith(ext) || !zip.getEntry(posix.join('ppt/slides', file))?.header.size)
          issues.push(prefix + 'Missing Mermaid artwork ' + ext);
      }
    }
    const fullImage = frame.type === 'image' && (!frame.layout || frame.layout === 'full');
    if (frame.type === 'image') {
      const name = fullImage ? 'Full image' : 'Illustration';
      if (
        !all(doc, 'p:pic').some((pic) => all(pic, 'p:cNvPr')[0]?.getAttribute('name') === name) ||
        (pdf && !layout?.images)
      )
        issues.push(prefix + 'Missing image.');
    }
    if (!fullImage) expect(frame.title);
    if (styled.has(frame.type) && !fullImage) {
      if (['comparison', 'two-column'].includes(frame.type)) {
        for (const col of [frame.leftContent, frame.rightContent]) {
          if (col) for (const line of col.split(/\r?\n/)) expect(line.replace(/^[-*]\s+/, ''));
        }
      }
      if (frame.type === 'agenda')
        for (const item of frame.agendaData?.items ?? []) {
          expect(item.title);
          if (item.description) expect(item.description);
        }
      if (frame.description) expect(frame.description);
      if (frame.content && ['content', 'title', 'closing'].includes(frame.type)) {
        if (frame.revisionGuide || frame.design?.recipe === 'numbered' || (frame.design?.baseId ?? frame.design?.id)==='key-personnel-cv') frame.content.split('\n').forEach(expect);
        else expect(frame.content);
      }
      if (frame.hero) {
        expect(frame.hero.value);
        expect(frame.hero.label);
      }
      for (const card of frame.metricCardsData?.cards ?? []) {
        expect(card.value);
        expect(card.label);
        if (card.trendValue && card.trend) expect(card.trendValue);
      }
      for (const member of frame.teamData?.members ?? []) {
        expect(member.name);
        expect(member.role);
        if (member.bio) expect(member.bio);
      }
      for (const column of frame.kanbanData?.columns ?? []) {
        expect(column.header);
        column.cards.forEach(expect);
      }
      for (const item of frame.stats ?? []) {
        expect(item.value);
        expect(item.label);
        if (item.caption) expect(item.caption);
      }
      for (const step of frame.processData?.steps ?? []) {
        expect(step.title);
        if (step.description) expect(step.description);
      }
      for (const item of frame.iconGridData?.items ?? []) {
        expect(item.title);
        expect(item.desc);
      }
    }
    if (/https?:\/\/preview--|image prompt|lorem ipsum|\[Chart:|data missing/i.test(parts.join(' ')))
      issues.push(prefix + 'Unresolved placeholder or preview address.');
    const blocks = frame.exhibit?.blocks ?? [];
    const tables = frame.type === 'table' ? [frame.tableData!] : blocks.filter((b) => b.kind === 'table');
    const charts = frame.type === 'chart' ? [frame.chartData!] : blocks.filter((b) => b.kind === 'chart');
    if (frame.exhibit) {
      if (frame.description) expect(frame.description);
      if (frame.exhibit.callout) expect(frame.exhibit.callout);
      for (const v of frame.exhibit.required ?? []) expect(v);
      if (tables.length !== all(doc, 'a:tbl').length || charts.length !== all(doc, 'c:chart').length)
        issues.push(prefix + 'Missing native exhibit.');
      let offset = 0;
      const groups = all(doc, 'p:grpSp');
      for (const [index, b] of blocks.entries()) {
        if (b.title) expect(b.title);
        if (b.kind === 'graph') {
          const ids = new Map(b.nodes.map((node, j) => [node.id, offset + j + 1]));
          for (const node of b.nodes) {
            const g = groups.find(
              (g) => all(g, 'p:cNvPr')[0].getAttribute('name') === 'Step ' + ids.get(node.id),
            );
            if (
              !g ||
              !compact(content(g)).includes(compact(node.label)) ||
              (node.icon && !frame.reviewStyle?.hideIcons?.includes(index) && !all(g, 'a:custGeom').length)
            )
              issues.push(prefix + 'Missing graph node or icon ' + node.id);
          }
          for (const [k, w] of b.edges.entries()) {
            const wire = frame.diagram?.wires.find(
              (v) => v.name === 'Region ' + (index + 1) + ' edge ' + (k + 1),
            );
            if (wire?.from !== ids.get(w.from) || wire?.to !== ids.get(w.to))
              issues.push(prefix + 'Incorrect graph endpoints.');
            if (w.label) expect(w.label);
          }
          offset += b.nodes.length;
        } else if (b.kind === 'layers')
          b.rows.forEach((r, j) => {
            const g = groups.find(
              (g) =>
                all(g, 'p:cNvPr')[0].getAttribute('name') === 'Region ' + (index + 1) + ' layer ' + (j + 1),
            );
            if (!g || compact(content(g)) !== compact(r.label + r.items.join('')))
              issues.push(prefix + 'Changed layer ' + r.label);
          });
        else if ('items' in b)
          for (const v of b.items) {
            expect(v.label);
            if (v.value) expect(v.value);
            if (v.detail) expect(v.detail);
            if (v.slide) {
              const label = all(doc, 'p:sp').find(
                (obj) =>
                  compact(content(obj)) === compact(v.label) &&
                  all(obj, 'a:hlinkClick').some((link) =>
                    target('slide').some(
                      (rel) =>
                        rel.getAttribute('Id') === link.getAttribute('r:id') &&
                        rel.getAttribute('Target') === 'slide' + v.slide + '.xml',
                    ),
                  ),
              );
              if (!label) issues.push(prefix + 'Broken navigation for ' + v.label.slice(0, 40));
            }
          }
        else if (b.kind === 'statement') {
          expect(b.text);
          if (b.detail) expect(b.detail);
        }
      }
    }
    for (const [index, table] of tables.entries()) {
      const tbl = all(doc, 'a:tbl')[index];
      const rows = tbl ? all(tbl, 'a:tr') : [];
      const expected = [table.headers, ...table.rows];
      if (expected.length !== rows.length) issues.push(prefix + 'Missing table rows.');
      expected.forEach((r, j) => {
        const cells = rows[j] ? all(rows[j], 'a:tc') : [];
        if (pdf && (frame.substitution || frame.workflowFallback === 'table'))
          for (const cell of r) String(cell).split(/\r?\n/).forEach(expect);
        const compare = frame.substitution || frame.workflowFallback === 'table'
          ? (v: string) => v.replace(/\s+/g, ' ').trim() : compact;
        if (cells.length !== r.length || r.some((v, k) => compare(String(v)) !== compare(
          all(cells[k], 'a:p').map(content).join(' '),
        )))
          issues.push(prefix + 'Table cells changed.');
      });
    }
    for (const [index, expected] of charts.entries()) {
      const rels = all(xml('ppt/slides/_rels/slide' + (i + 1) + '.xml.rels'), 'Relationship');
      const id = all(doc, 'c:chart')[index]?.getAttribute('r:id');
      const target = rels.find((r) => r.getAttribute('Id') === id)?.getAttribute('Target');
      const path = target ? posix.resolve('/ppt/slides', target).slice(1) : '';
      if (!path || !zip.getEntry(path)) issues.push(prefix + 'Editable chart missing.');
      else {
        const chart = xml(path),
          series = all(chart, 'c:ser');
        const chartRel = xml(posix.join(posix.dirname(path), '_rels', posix.basename(path) + '.rels'));
        const sheet = all(chartRel, 'Relationship')
          .find(
            (r) =>
              r.getAttribute('Target')?.endsWith('.xlsx') &&
              r.getAttribute('Id') === all(chart, 'c:externalData')[0]?.getAttribute('r:id'),
          )
          ?.getAttribute('Target');
        if (!sheet || !zip.getEntry(posix.resolve('/', posix.dirname(path), sheet).slice(1)))
          issues.push(prefix + 'Editable workbook missing.');
        else
          try {
            const book = await readWorkbook(
              zip.readFile(posix.resolve('/', posix.dirname(path), sheet).slice(1))!,
            );
            const rows = book[0].text
              .split('\n')
              .slice(1)
              .map((r) => r.split('\t'));
            if (
              rows.length !== expected.categories.length + 1 ||
              expected.series.some(
                (v, k) =>
                  rows[0][k + 1] !== v.name ||
                  expected.categories.some(
                    (c, j) =>
                      rows[j + 1][0] !== c ||
                      rows[j + 1][k + 1] === '' ||
                      Number(rows[j + 1][k + 1]) !== v.values[j],
                  ),
              )
            )
              issues.push(prefix + 'Embedded workbook data differs from the plan.');
          } catch {
            issues.push(prefix + 'Unreadable embedded workbook.');
          }
        const labels = (e: Element, tag: string) =>
          all(e, tag).flatMap((a) => all(a, 'c:v').map((v) => v.textContent ?? ''));
        if (
          series.length !== expected.series.length ||
          series.some((s, k) => {
            const values = labels(s, 'c:val'),
              categories = labels(s, 'c:cat');
            return (
              labels(s, 'c:tx')[0] !== expected.series[k].name ||
              values.length !== expected.categories.length ||
              categories.length !== expected.categories.length ||
              values.some(
                (v, j) =>
                  Number(v) !== expected.series[k].values[j] || categories[j] !== expected.categories[j],
              )
            );
          })
        )
          issues.push(prefix + 'Chart data differs from the plan.');
      }
    }
    if ((frame.exhibit && frame.diagram) || ['timeline', 'process', 'swimlane'].includes(frame.type)) {
      try {
        issues.push(...inspectDiagram(doc, frame).map((msg) => prefix + msg));
      } catch (error) {
        issues.push(
          prefix + 'Cannot verify diagram layout. ' + (error instanceof Error ? error.message : ''),
        );
      }
    }
    const destination =
      frame.jump?.slide ??
      (!fullImage && styled.has(frame.type) && count > 1 ? (i + 1 === count ? 1 : i + 2) : undefined);
    const destinations = [
      { target: destination, name: 'Navigation' },
      ...(frame.agendaData?.items ?? []).map((item, index) => ({
        target: item.slide,
        name: 'Topic ' + index,
      })),
    ];
    for (const { target, name } of destinations) {
      if (!target) continue;
      const rel = xml('ppt/slides/_rels/slide' + (i + 1) + '.xml.rels');
      if (!linksTo(doc, rel, name, target))
        issues.push(prefix + 'Broken navigation.');
    }
    if (
      frame.capture &&
      (!all(doc, 'p:pic').some(
        (pic) => all(pic, 'p:cNvPr')[0]?.getAttribute('name') === 'Evidence capture',
      ) ||
        (pdf && !layout?.images))
    )
      issues.push(prefix + 'Missing dashboard capture.');
    issues.push(...inspectVisuals(doc, frame, width, height, layout).map((v) => prefix + v));
    if (!pdf) continue;
    // Compare every paragraph, including actions and the page marker, rather
    // than matching a handful of numbers anywhere in a rendered document.
    const remaining = new Map<string, number>();
    for (const node of all(doc, 'a:p')) {
      const v = compact(content(node));
      if (v.length > 0) remaining.set(v, (remaining.get(v) ?? 0) + 1);
    }
    for (const [v, repeats] of remaining) {
      if (visible.split(v).length - 1 < repeats)
        issues.push(prefix + 'Missing rendered text: ' + v.slice(0, 55));
    }
    if (
      !layout ||
      (!fullImage && !layout.boxes.length) ||
      Math.abs(layout.width / layout.height - width / height) > 0.02
    ) {
      issues.push(prefix + 'Missing or distorted page.');
      continue;
    }
    for (const [j, b] of layout.boxes.entries()) {
      if (b.x < -1 || b.y < -1 || b.x + b.width > layout.width + 1 || b.y + b.height > layout.height + 2)
        issues.push(prefix + 'Text crosses the page boundary.');
      if (b.height < 8.5) warnings.push(prefix + 'Review small labels.');
      for (let k = 0; k < j; k++) {
        const a = layout.boxes[k];
        if (
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 4 &&
          Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.55 * Math.min(a.height, b.height)
        ) {
          issues.push(prefix + 'Overlapping text.');
          break;
        }
      }
    }
  }
  return {
    passed: !issues.length,
    issues: [...new Set(issues)].slice(0, 100),
    warnings: [...new Set(warnings)],
    repairs: [],
    pages: pdf ? pages.length : count,
    verified: issues.length ? 'draft' : pdf ? 'render' : 'structure',
  };
}
export async function reviewExport(
  bytes: Buffer,
  frames: Frame[],
  signal: AbortSignal,
  converter?: (b: Buffer) => Promise<Buffer>,
  structureOnly = false,
) {
  const review = await critique(bytes, frames);
  const structure = [...review.issues];
  const renderer: import('../artifact-preview/provider').RenderReceipt = { queueMs: 0, submissions: 0 };
  if (!review.passed) return { review, structure };
  if (structureOnly) {
    await inspect(bytes, 'pptx', signal);
    review.passed = false;
    review.verified = 'draft';
    renderer.failure = 'SAFETY_REBUILD';
    review.issues.push('Render service could not verify this draft.');
    return { review, structure, renderer };
  }
  if (!capabilities.render || (!converter && process.env.ARTIFACT_PREVIEW_ENABLED !== 'true')) {
    review.passed = false;
    review.verified = 'draft';
    review.issues.push('Render service disabled. Check this draft before sharing.');
    return { review, structure };
  }
  try {
    await inspect(bytes, 'pptx', signal);
    const pdf = converter
      ? await converter(Buffer.from(bytes))
      : await (await import('../artifact-preview/provider')).convertForReview(Buffer.from(bytes), 'pptx', signal, renderer);
    return { review: await critique(bytes, frames, pdf), pdf, structure, renderer: converter ? undefined : renderer };
  } catch (error) {
    signal.throwIfAborted();
    if (converter) throw error;
    review.passed = false;
    review.verified = 'draft';
    renderer.failure ??= 'RENDER_VALIDATION';
    review.issues.push(['QUEUE_TIMEOUT', 'RENDERER_BUSY', 'PREVIEW_BUSY'].includes(renderer.failure)
      ? 'Renderer queue busy. The exported draft still needs visual review.'
      : 'Render service could not verify this draft.');
    return { review, structure, renderer };
  }
}
