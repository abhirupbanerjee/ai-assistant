import {measureBody,drawBody} from '../design-library/compose';
import {gap} from '../design-library/catalog';
import { dataNotice, noticeColor } from './data-warning';
import { headerExtra, lines } from './measure';
import { layoutDiagram } from './diagram';
import Pptx from 'pptxgenjs';
import sharp from 'sharp';
import { geometry } from './symbols';
import { icons } from './icons';
import { gridGeometry, fit, widths, type Story, type Frame } from './storyboard';
import { chartColors, deckColors, mix, plotStyle } from './palette';
import { footerItems, titleArea } from './folio';

import { layouts, renderBody } from './layouts';
export const styled = new Set(layouts);
export type Asset = { name: string; svg: string };
export function renderFrame(
  deck: Pptx,
  story: Story,
  s: Frame,
  font: string,
  n: number,
  count: number,
  assets: Asset[],
  compact: boolean,
  image?: Buffer,
  drawing?: import('./mermaid-art').DiagramArt,
) {
  const page = deck.addSlide();
  const cover = s.type === 'title' || s.type === 'closing';
  const d=story.designLibrary && s.design;
  const colors = deckColors(story, cover, !!s.diagram);
  if(d && !colors.dark){
    const tokens=story.designLibrary!.pack.tokens;
    colors.ink=tokens.ink;
    if(s.type==='title' && !story.logo && story.designLibrary?.coverInk && !story.palette?.length && story.accentColor===tokens.accent){
      Object.assign(colors,{background:tokens.ink,ink:'FFFFFF',accent:'B6E6E2',muted:'E5EDF5',dark:true});
    }
  }
  const { background, ink, accent, muted, tint, dark, series, soft, band, onBand, outline, connector } = colors;
  page.background = { color: background };
  function text(
    str: string,
    x: number,
    y: number,
    w: number,
    h: number,
    pt: number,
    min: number,
    color = ink,
    bold = false,
    name?: string,
    target?: number,
  ) {
    if (!str) return;
    const heading=name==='Headline'?s.reviewStyle?.heading:undefined;
    if(heading)pt+=heading.size==='compact'?-3:heading.size==='large'?4:0;
    // A task and its background move together as one editable PowerPoint shape.
    const card = s.type === 'kanban' && name?.startsWith('Task ');
    const result = fit(str, font, card ? w - 0.2 : w, h, pt - (compact && pt > min ? 1 : 0), min, bold);
    if (!result)
      throw Error(
        'Slide ' +
          n +
          ' needs more room for ' +
          (name || 'text') +
          '. Shorten the copy or add a continuation slide.',
      );
    page.addText(result.text, {
      x,
      y,
      w,
      h,
      objectName: name,
      margin: card ? [7.2, 0, 7.2, 0] : 0,
      ...(card ? { fill: { color: tint } } : {}),
      fontFace: font,
      fontSize: result.size,
      ...(name === 'Headline' && !story.legacyStyle ? {align:'left' as const} : heading ? {align:heading.align} : {}),
      ...(!story.legacyStyle && (name === 'Navigation' || name === 'Page') ? {align: 'right' as const} : {}),
      bold,
      color,
      valign: name?.startsWith('Column detail') || name === 'Detail' ||
        (!story.legacyStyle && name === 'Headline') ? 'top' : 'middle',
      paraSpaceAfter: 0,
      paraSpaceBefore: 0,
      wrap: false,
      ...(target ? { hyperlink: { slide: target, tooltip: str } } : {}),
    });
  }
  async function icon(kind: string, x: number, y: number, size: number, objectName: string) {
    const key = Object.hasOwn(icons, kind) ? (kind as keyof typeof icons) : 'idea';
    const svg = icons[key].replace('currentColor', '#' + accent);
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    assets.push({ name: objectName, svg });
    page.addImage({
      data: 'data:image/png;base64,' + png.toString('base64'),
      x,
      y,
      w: size,
      h: size,
      objectName,
      altText: key,
    });
  }
  function rule(x: number, y: number, w: number, color: string) {
    page.addShape(deck.ShapeType.rect, { x, y, w, h: 0.018, fill: { color }, line: { transparency: 100 } });
  }
  return (async () => {
    let flowPoints: number | undefined;
    const fullImage = image && (!s.layout || s.layout === 'full');
    const nav =
      s.jump ??
      ((!fullImage || !story.legacyStyle) && count > 1
        ? { slide: n === count ? 1 : n + 1, label: n === count ? 'Back to start' : 'Next' }
        : undefined);
    if (fullImage && story.legacyStyle) {
      page.addImage({
        data:
          'data:image/png;base64,' +
          (await sharp(image).resize(1600, 900, { fit: 'cover' }).png().toBuffer()).toString('base64'),
        x: 0,
        y: 0,
        w: 10,
        h: 5.625,
        objectName: 'Full image',
      });
    } else {
      let start = 0.5;
      if (story.logo) {
        const data = await sharp(story.logo, { limitInputPixels: 8_000_000 })
          .resize(260, 60, { fit: 'contain', background: '#00000000' })
          .png()
          .toBuffer();
        page.addImage({
          data: 'data:image/png;base64,' + data.toString('base64'),
          x: 0.5,
          y: story.legacyStyle ? 0.13 : 0.025,
          w: 1.3,
          h: 0.3,
          altText: 'Organization logo',
        });
        start = 2;
      }
      if (story.legacyStyle) {
        text(
          story.organizationName || story.title,
          start,
          0.15,
          9.05 - start,
          0.3,
          11,
          9,
          accent,
          true,
          'Brand',
        );
        text(
          String(n).padStart(2, '0') + ' / ' + String(count).padStart(2, '0'),
          8.86,
          0.16,
          0.85,
          0.26,
          10,
          9,
          muted,
          false,
          'Page',
        );
      } else if (story.organizationName) {
        text(story.organizationName, start, 0.025, 6.45 - start, 0.31, 11, 9, accent, true, 'Brand');
      }
      if (story.legacyStyle) rule(0.5, 0.56, 9, tint);
      const headline = s.type === 'title';
      const guide = s.revisionGuide && !s.substitution && !s.description && s.content?.split('\n').length===5 &&
        fit(s.title,font,9,0.6,23,16,true);
      const extra = headline ? 0 : headerExtra(s.title, font);
      const figureTitle = s.type === 'mermaid' && !s.description && !extra;
      const size = headline ? 34 : guide ? 23 : figureTitle ? 21 : d?.heading ?? 26;
      const measured = size + (s.reviewStyle?.heading?.size === 'large' ? 4 : 0);
      const title = story.legacyStyle
        ? { x: 0.49, y: headline ? 0.84 : figureTitle ? 0.59 : 0.65, w: 9 }
        : titleArea(10, 5.625);
      const maxHeight = headline ? 1.36 : guide ? 0.6 : figureTitle ? 0.43 : 0.86 + extra;
      const titleH = !story.legacyStyle && lines(s.title, font, measured, title.w, true)?.length === 1
        ? Math.min(maxHeight, measured * 1.32 / 72) : maxHeight;
      const customCover=headline && d && !s.reviewStyle?.heading && measureBody(s,d,font,0,colors);
      if(!customCover) text(
        s.title,
        title.x,
        title.y,
        title.w,
        titleH,
        size,
        headline ? 23 : guide ? 16 : 19,
        ink,
        true,
        'Headline',
      );
      const split = s.layout && s.layout !== 'full' && (image || s.type === 'metric-cards');
      const oldTop = guide ? 1.27 : figureTitle ? 1.08 : (s.description && !split ? 2.03 : 1.56) + extra;
      const contextY = story.legacyStyle ? 1.51 + extra : title.y + titleH + 0.025;
      const normalTop = story.legacyStyle || headline ? oldTop
        : Math.min(oldTop, contextY + (s.description && !split ? 0.55 : 0.12));
      if (s.description && !headline && !split)
        text(s.description, 0.51, contextY, 8.95, 0.47, 14, 12, s.revisionGuide ? accent : muted, false, 'Context');
      const top = d && !headline ? Math.min(oldTop,normalTop+gap(d)*.62) : normalTop;
      const available = 5 - top;
      if(d && !headline && d.emphasis!=='plain'){
        if(d.emphasis==='rule') rule(.5,top-.06,9,outline);
        else page.addShape(deck.ShapeType.rect,{x:.25,y:title.y+.04,w:.055,h:titleH-.04,fill:{color:accent},line:{transparency:100}});
      }
      const geometryPlan=customCover || (!headline && d && measureBody(s,d,font,top,colors));
      if(geometryPlan) drawBody(page,geometryPlan,font);
      else if (s.workflowFallback === 'image') {
        const png = story.diagramImages?.get(s.sourceIndex! + 1);
        if (!png) throw Error('Missing verified diagram artwork.');
        const { width, height } = await sharp(png, { limitInputPixels:16_000_000 }).metadata();
        if (!width || !height) throw Error('Invalid diagram artwork.');
        const scale = Math.min(9.2 / width, available / height);
        const w = width * scale, h = height * scale;
        page.addImage({ data:'data:image/png;base64,' + png.toString('base64'),
          x:(10-w)/2, y:top+(available-h)/2, w, h,
          objectName:'Generated diagram', altText:s.title + '. Diagram source in speaker notes.' });
      } else if (s.type === 'mermaid') {
        if (!drawing) throw Error('Missing Mermaid artwork.');
        const room = available + (story.footer && !story.legacyStyle ? 0 : 0.13);
        const scale = Math.min(9.36 / drawing.width, room / drawing.height);
        const w = drawing.width * scale, h = drawing.height * scale;
        if (drawing.flowFont) flowPoints = drawing.flowFont * scale;
        const name = 'Mermaid diagram';
        const artwork = story.retainedMermaid?.get(s.sourceIndex! + 1) ?? drawing;
        assets.push({ name, svg: artwork.svg });
        page.addImage({
          data: 'data:image/png;base64,' + artwork.png.toString('base64'),
          x: (10 - w) / 2, y: top + (room - h) / 2, w, h,
          objectName: name, altText: s.title + '. Mermaid source in speaker notes.',
        });
      } else if (image && fullImage) {
        // Keep the entire illustration clear of the shared title and footer.
        const data = await sharp(image).resize(1600, 900, { fit: 'contain', background: '#' + background }).png().toBuffer();
        const w = available * 16 / 9;
        page.addImage({ data:'data:image/png;base64,' + data.toString('base64'), x:(10 - w)/2, y:top,
          w, h:available, objectName:'Full image', altText:s.title });
      } else if (image) {
        const upper = s.layout === 'split-top',
          right = s.layout === 'split-right';
        const w = upper ? 9 : 5,
          h = upper ? available - 1.28 : available;
        const data = await sharp(image)
          .resize(Math.round(w * 150), Math.round(h * 150), { fit: 'contain', background: '#' + background })
          .png()
          .toBuffer();
        page.addImage({
          data: 'data:image/png;base64,' + data.toString('base64'),
          x: right ? 4.5 : 0.5,
          y: top + (upper ? 1.28 : 0),
          w,
          h,
          objectName: 'Illustration',
        });
        text(
          s.description || s.content || '',
          upper || right ? 0.5 : 5.8,
          top,
          upper ? 9 : 3.7,
          upper ? 1.18 : h,
          17,
          12,
          ink,
          false,
          'Caption',
        );
      } else if (headline) {
        if (s.hero) {
          text(s.hero.value, 0.48, 2.38, 4.35, 1.38, 62, 32, accent, true, 'Main figure');
          text(s.hero.label, 4.98, 2.36, 4.47, 1.4, 20, 14, ink, true, 'Main figure label');
        }
        const body = [s.description, s.content].filter(Boolean).join('\n');
        text(
          body,
          0.51,
          s.hero ? 4 : story.legacyStyle ? 2.47 : title.y + titleH + 0.22,
          8.9,
          s.hero ? 0.95 : 2.3,
          19,
          14,
          muted,
          false,
          'Opening argument',
        );
      } else if (s.capture) {
        const data = await sharp(s.capture, { limitInputPixels: 16_000_000 })
          .resize(1280, 720, { fit: 'contain', background: '#ffffff' })
          .png()
          .toBuffer();
        // Preserve the width reserved for the walkthrough beside a screenshot.
        const h = Math.min(available, 5 - oldTop);
        const w = (h * 16) / 9;
        page.addImage({
          data: 'data:image/png;base64,' + data.toString('base64'),
          x: 0.5,
          y: top + (available - h) / 2,
          w,
          h,
          altText: 'Approved dashboard view',
          objectName: 'Evidence capture',
        });
        text(s.content || '', w + 0.85, top, 8.6 - w, available, 17, 13, ink, true, 'Walkthrough');
      } else if (s.type === 'table') {
        const t = s.tableData!;
        // Keep the status word editable and legible independently of colour.
        const rag=(value:string,j:number)=>{
          if(!d || !/^(rag|risk rating|rag status)$/i.test(t.headers[j].trim()))return;
          switch(value.trim().toLowerCase()){
            case 'red': return 'A32032';
            case 'amber': return '8C4B00';
            case 'green': return '09634C';
          }
        };
        const rows = [t.headers, ...t.rows].map((cells, i) =>
          cells.map((value, j) => ({
            text: String(value),
            options: {
              bold: i === 0 || j === 0 || !!rag(String(value),j),
              fill: { color: rag(String(value),j) ?? (i === 0 ? d && !dark ? ink : band : i % 2 ? tint : background) },
              color: rag(String(value),j) ? 'FFFFFF' : i === 0 ? d && !dark ? 'FFFFFF' : onBand : ink,
              fontSize: i === 0 ? 12 : 11,
              align: s.reviewStyle?.table?.[j-16] ?? (j === 0 ? ('left' as const) : d && /^[-+$£€(\d]/.test(String(value)) ? 'right' as const : ('center' as const)),
            },
          })),
        );
        page.addTable(rows, {
          x: 0.5,
          y: top,
          w: 9,
          colW: widths(s),
          rowH: d && s.rowHeights ? s.rowHeights.map(h=>h+Math.min(.27,Math.max(0,available-s.rowHeights!.reduce((a,b)=>a+b,0)-.08)/s.rowHeights!.length)) : s.rowHeights,
          fontFace: font,
          margin: [0.02, 0.075, 0.02, 0.075],
          border: { type: 'none' },
          autoPage: false,
          valign: 'middle',
          objectName: 'Evidence table',
        });
      } else if (s.type === 'chart') {
        const c = s.chartData!;
        const data = c.series.map((v) => ({ name: v.name, values: v.values, labels: c.categories }));
        page.addChart(deck.ChartType[c.chartType], data, {
          x: 0.47,
          y: top,
          w: 9.04,
          h: available,
          showLegend: c.showLegend ?? (data.length > 1 || ['pie', 'doughnut'].includes(c.chartType)),
          legendPos: d ? 't' : 'b',
          legendFontFace: font,
          legendFontSize: 11,
          legendColor: ink,
          catAxisLabelFontFace: font,
          valAxisLabelFontFace: font,
          valAxisLabelFontSize: 11,
          catAxisLabelFontSize: 10,
          catAxisLabelColor: muted,
          valAxisLabelColor: muted,
          showValue: c.showValues ?? false,
          dataLabelPosition: 't',
          dataLabelColor: ink,
          dataLabelFormatCode: data.every((v) => v.values.every(Number.isInteger)) ? '#,##0' : '#,##0.##',
          valAxisLabelFormatCode: '#,##0.##',
          ...(c.chartType === 'bar' && data.every((v) => v.values.every((n) => n >= 0))
            ? { valAxisMinVal: 0 }
            : {}),
          dataLabelFontBold: true,
          dataLabelFontSize: 11,
          lineSize: 2.6,
          lineDataSymbolSize: 6,
          lineDataSymbol: 'circle',
          valGridLine: { color: tint, size: 1 },
          ...s.chartAxis,
          ...plotStyle(colors, c.chartType),
          chartColors: chartColors(colors, c, story.legacyStyle ? (s.mermaid ? 'mermaid' : 'standard') : undefined),
          ...(c.yAxisLabel
            ? { showValAxisTitle: true, valAxisTitle: c.yAxisLabel, valAxisTitleColor: ink }
            : {}),
        });
      } else if (s.diagram) {
        // Reflow the existing graph into the taller body. Keep the original
        // measured route if its alternative cannot be routed safely.
        if (top < oldTop) {
          try { s.diagram = layoutDiagram(s, font, top); }
          catch (err) {
            if (!(err instanceof Error && /needs more room|No clear route/.test(err.message))) throw err;
          }
        }
        const palette = { accent, ink, background, muted, tint };
        // Diagram parts use 'background' for reversed text on a colored
        // shape. The light theme uses dark labels on pale fills instead.
        const fills = soft && !s.timelineData?.gantt ? { ...palette, accent: band } : palette;
        const labels = soft ? { ...palette, background: onBand } : palette;
        for (const p of s.diagram.parts) {
          const { x, y, w, h, name } = p,
            role = p.flowStyle?.role,
            border = role === 'failure' ? series[1] : role === 'success' ? series[2] : role ? accent : muted,
            color = s.timelineData?.gantt && p.kind === 'flowChartDocument'
              ? (d && !dark && !story.palette?.length && accent === story.designLibrary!.pack.tokens.accent
                ? story.designLibrary!.pack.tokens.secondary : series[1] ?? accent)
              : !p.flowStyle ? (p.kind === 'text' ? labels : fills)[p.color]
              : story.legacyStyle ? p.flowStyle.fill : mix(background, border, 0.12);
          if (p.kind === 'icon') {
            const requested = (s.processData ?? s.swimlaneData)?.steps.find(
              (step) => 'Step ' + step.number === p.group,
            )?.icon;
            if (requested && !s.replaceableIcons)
              page.addShape('custGeom' as Pptx.ShapeType, {
                objectName: name,
                x,
                y,
                w,
                h,
                points: geometry(requested, w),
                line: { color: p.color === 'background' ? onBand : accent, width: soft ? 1 : 1.45 },
                fill: { color: background, transparency: 100 },
              });
            else await icon(p.text!, x, y, w, name);
          } else if (p.kind === 'text') {
            page.addText(p.text!, {
              x,
              y,
              w,
              h,
              objectName: name,
              margin: 0,
              fontFace: font,
              fontSize: p.size,
              bold: p.bold,
              color,
              align: p.center ? 'center' : 'left',
              valign: 'middle',
              wrap: false,
              paraSpaceAfter: 0,
              paraSpaceBefore: 0,
            });
          } else
            page.addShape(p.flowStyle ? deck.ShapeType.roundRect : deck.ShapeType[p.kind], {
              x,
              y,
              w,
              h,
              objectName: name,
              fill: { color },
              line: p.flowStyle ? {
                color: story.legacyStyle ? p.flowStyle.border : soft ? mix(background, border, 0.55) : border,
                width: soft ? 0.65 : 0.8, dashType: p.flowStyle.dashed ? 'dash' : 'solid',
              } : p.outline ? { color: outline, width: soft ? 0.7 : 1.25 } : { transparency: 100 },
            });
        }
        for (const edge of s.diagram.wires) {
          // The native pass sets the path and attaches it to both group IDs.
          page.addShape(deck.ShapeType.line, {
            x: 0.5,
            y: top,
            w: 0.1,
            h: 0,
            line: { color: connector, width: soft ? 1 : 1.6, endArrowType: 'triangle' },
            objectName: edge.name,
          });
        }
      } else if (s.type === 'stats') {
        const stats = s.stats!,
          w = 9 / stats.length;
        stats.forEach((v, i) => {
          const x = 0.5 + i * w;
          text(v.label, x, top + 0.08, w - 0.12, 0.75, 16, 12, muted, true, 'Measure');
          text(v.value, x, top + 0.85, w - 0.12, 1.05, 35, 20, accent, true, 'Value');
          text(v.caption || '', x, top + 1.97, w - 0.12, available - 1.97, 14, 11, ink, false, 'Caption');
        });
      } else if (s.type === 'icon-grid') {
        const items = s.iconGridData!.items;
        const grid = gridGeometry(s, font);
        const { columns, pitch, height: h, width, heading, detail } = grid ?? {
          columns: 2, pitch: 4.6, height: available / Math.ceil(items.length / 2),
          width: 3.8, heading: 0.59, detail: Math.min(1.14, available / Math.ceil(items.length / 2) - 0.64),
        };
        for (const [i, v] of items.entries()) {
          const x = 0.5 + (i % columns) * pitch,
            y = top + Math.floor(i / columns) * h;
          if (v.icon) await icon(v.icon, x, y + 0.15, 0.36, 'Symbol ' + i);
          text(v.title, x + 0.52, y, width, heading, 16, 12, ink, true, 'Item');
          text(v.desc, x + 0.52, y + heading + 0.02, width, detail, 13, 11, muted, false, 'Detail');
        }
      } else if (s.type === 'closing') {
        const entries = (s.content || story.brief?.decision || '').split('\n').filter(Boolean);
        for (const [i, v] of entries.entries()) {
          const h = available / entries.length;
          await icon(
            ['decision', 'owner', 'verify', 'next'][i] || 'action',
            0.52,
            top + i * h + (h - 0.35) / 2,
            0.35,
            'Action ' + i,
          );
          text(v, 1.1, top + i * h, 8.38, h, 18, 13, ink, true, 'Decision');
        }
      } else if (s.revisionGuide && (s.description || s.substitution) && s.content) {
        text(s.content, 0.51, top, 8.98, available, 17, 14, ink, false, 'Summary');
      } else if (s.revisionGuide && s.content) {
        // Reproduce an existing legacy page when editing a different slide.
        const rows = s.content.split('\n');
        const labels = ['Presentation', 'Slide '+n, 'What to show', 'Key details', 'Evidence'];
        const pitch=available/labels.length;
        const height=pitch-0.04;
        const size=15;
        const strong=(i:number)=>i===1;
        if (rows.length===labels.length && rows.every((line,i)=>
          fit(line,font,7.28,height,size,13,strong(i)) && fit(labels[i],font,1.58,height,14,12,true))) {
          rows.forEach((line,i)=>{
            const y=top+i*pitch;
            if(i) rule(0.5,y-0.02,9,tint);
            text(labels[i],0.5,y,1.58,height,14,12,accent,true,'Revision label '+(i+1));
            text(line,2.22,y,7.28,height,size,13,ink,strong(i),'Revision instruction '+(i+1));
          });
        } else text(s.content,0.5,top,9,available,16,12,ink,false,'Revision instructions');
      } else if (s.type === 'content' && s.content) {
        if (s.icon && Object.hasOwn(icons, s.icon)) await icon(s.icon, 0.5, top + 0.14, 0.4, 'Topic');
        text(s.content, 1.12, top, 8.38, available, 16, 14, ink, false, 'Body');
      } else if (s.type !== 'content')
        renderBody(deck, page, s, top, colors, text);
    }
    if (story.legacyStyle) {
      if (s.unverifiedData) {
        text(dataNotice, 0.5, story.footer ? 5.04 : 5.14, 6.2, story.footer ? 0.21 : 0.34,
          13, 10, noticeColor(dark), true, 'Data review warning');
      }
      if (story.footer) text(story.footer, 0.5, s.unverifiedData ? 5.27 : 5.16, 6, 0.32, 10, 9, muted, false, 'Footer');
      if (nav) text(nav.label, 6.82, 5.14, 2.8, 0.34, 11, 9, accent, true, 'Navigation', nav.slide);
    } else {
      if (nav) text(nav.label, 6.7, 0.025, 2.8, 0.31, 11, 9, accent, true, 'Navigation', nav.slide);
      const names = {name:'Footer name', page:'Page', source:'Footer', 'data review warning':'Data review warning'};
      for (const item of footerItems(story.title, s.title, n, count, font, 0.5, 9, 5.625, muted, dark, story.footer, s.unverifiedData)) {
        text(item.label, item.x, item.y, item.w, item.h, item.size, 10, item.color, !!item.bold, names[item.role]);
      }
    }
    page.addNotes(
      [
        s.speakerNotes,
        s.takeaway,
        s.evidence,
        ...(s.claims ?? []).map((c) =>
          [c.label, c.status, c.value, c.unit, c.period, c.source].filter((v) => v !== undefined).join(' · '),
        ),
        story.brief?.audience,
        s.mermaid && 'Mermaid source\n' + (drawing?.plottedSource ?? s.mermaid),
      ]
        .filter(Boolean)
        .join('\n') || s.title,
    );
    return flowPoints;
  })();
}
