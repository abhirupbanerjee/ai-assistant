import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { openPackage } from '../projects/office';
import type { PptxGenToolArgs } from '@/types/pptx-gen';
import { chartColors, contrast, deckColors } from './palette';
import { generatePptx } from './pptx-builder';
import { produce } from './produce';
import sharp from 'sharp';
import { plan } from './intent';
import { merge, snapshot, verifyUntouched, type Base } from './revisions';
import { sealReview } from './disposition';

function shape(slide: string, name: RegExp) {
  const doc = new DOMParser().parseFromString(slide, 'application/xml');
  const el = Array.from(doc.getElementsByTagName('p:sp')).find(o =>
    name.test(o.getElementsByTagName('p:cNvPr')[0]?.getAttribute('name') ?? ''));
  assert.ok(el, String(name));
  const attr = (tag: string, key: string) => Number(el.getElementsByTagName(tag)[0].getAttribute(key)) / 914400;
  return { x: attr('a:off','x'), y: attr('a:off','y'), w: attr('a:ext','cx'),
    h: attr('a:ext','cy'), text: el.textContent, links: el.getElementsByTagName('a:hlinkClick').length };
}

test('neutral light, custom and dark palettes maintain contrast and ordered chart series', () => {
  const light = deckColors({});
  assert.equal(light.background, 'FFFFFF');
  assert.equal(light.accent, '37475A');
  assert.deepEqual(deckColors({ palette: ['invalid', '#ggg'] }), light);
  const brand = deckColors({ palette: ['#483a86', '#AD5914', '483a86', '246B83'] });
  assert.deepEqual(brand.series.slice(0,3), ['483A86','AD5914','246B83']);
  assert.equal(deckColors({ accentColor: '#246B83', palette: ['483A86'] }).accent, '246B83');
  for (const theme of ['light', 'dark']) {
    const c = deckColors({ theme, palette: ['#fc0', '000', '#fff', '777777'] });
    assert.ok(contrast(c.background, c.accent) >= 4.5);
    for (const color of c.series) assert.ok(contrast(c.background, color) >= 3);
  }
  const bar = { series:[{}], categories:['one','two'], chartType:'bar' };
  assert.deepEqual(chartColors(brand, bar), ['483A86']);
  assert.deepEqual(chartColors(brand, {...bar, chartType:'pie'}), ['483A86','AD5914']);
  const many = chartColors(light, {...bar, series:Array(15).fill({})});
  assert.equal(many.length, 15);
  assert.equal(new Set(many).size, 12);
});

test('headlines move up, long titles clear navigation and scoped revisions retain the palette', async () => {
  const deck: PptxGenToolArgs = { title:'Energy', palette:['#483A86','#AD5914'], slides:[
    {type:'title',title:'Demand and supply'},
    {type:'content',title:'A long heading about electricity use and prices by sector across the United States',
      content:'Yearly demand', jump:{label:'Return to summary', slide:1}},
  ]};
  const result = await generatePptx(deck);
  const zip = openPackage(result.buffer);
  assert.match(zip.readAsText('ppt/theme/theme1.xml'), /<a:accent1><a:srgbClr val="483A86"/);
  const slide = (page: number) => zip.readAsText('ppt/slides/slide' + page + '.xml');
  for (const i of [1,2]) {
    const xml = slide(i);
    assert.match(xml, /<p:bg>.*?val="FFFFFF"/);
    const title = shape(xml, /^Headline$/), nav = shape(xml, /^Navigation$/);
    const name = shape(xml, /^Footer name$/), page = shape(xml, /^Page$/);
    assert.deepEqual([title.x, title.y], [0.5, 0.3375]);
    assert.ok(nav.y < 0.2 && nav.x > 6 && nav.links > 0);
    assert.ok(title.x + title.w <= nav.x || title.y >= nav.y + nav.h);
    assert.ok(name.y > 5 && page.y === name.y && name.x + name.w < page.x);
    assert.equal(page.text, '0' + i + ' / 02');
    if (i === 1) assert.match(name.text!, /Demand and supply/);
  }
  sealReview(result.review!, result.buffer);
  const saved = snapshot(deck, result.revisedSlides!, plan(deck, []), result.review!, [], result.buffer, false, []);
  assert.equal(saved?.styleVersion, 4);
  const base: Base = { label: {} as Base['label'], data:saved!, bytes:result.buffer, indices:[1],
    task:'Edit slide 2', structural:false };
  const edit = merge(base, { title:deck.title, palette:['FF0000'], slides:[{...deck.slides[1], title:'Prices'}] });
  assert.deepEqual(edit.deck.palette, deck.palette);
  verifyUntouched(base, (await generatePptx(edit.deck)).buffer, edit.ids);
});

test('cover, branded slide, full image and exhibit share one fixed left and top position', async () => {
  const image = await sharp({create:{width:160, height:90, channels:3, background:'#abc'}}).png().toBuffer();
  // Exhibit and generated image slides use separate export modes.
  for (const exhibit of [false, true]) {
    const result = await produce({
      title:'Grid', organizationName:'Energy office', logo:image, slides:[
        {type:'title', title:'Summary'},
        {type:'content',title:'Demand and supply',content:'Meter readings'},
        exhibit
          ? {type:'exhibit',title:'Local usage',exhibit:{version:1, section:'Local', blocks:[
            {kind:'statement',text:'Compare the meter readings.'}]}}
          : {type:'image',title:'Network map',imagePrompt:'Map',layout:'full'},
      ],
    }, {image: async () => image});
    const zip = openPackage(result.buffer);
    for (let i = 1; i <= 3; i++) {
      const xml = zip.readAsText('ppt/slides/slide' + i + '.xml');
      const title = shape(xml, /^Headline$/);
      assert.deepEqual([title.x,title.y,title.w], [0.5,0.3375,9]);
      assert.match(xml.split('name="Headline"')[1].split('</p:sp>')[0], /anchor="t"/);
      if (i === 3 && !exhibit) assert.match(xml, /Full image/);
    }
  }
});

test('dark exhibits keep footer sources, page numbers and navigation apart on all canvases', async () => {
  for (const canvas of ['compact','wide','standard'] as const) {
    const result = await generatePptx({ title:'Supply', theme:'dark', palette:['E2B472','9DCBF8'],
      brief:{purpose:'review', decision:'Compare costs', audience:'Team', canvas},
      slides:[1,2].map(n => ({ type:'exhibit' as const, title:'Electricity costs ' + n, evidence:'Utility report',
        jump:{label:'Contents',slide:n === 1 ? 2 : 1}, exhibit:{ version:1 as const, callout:'Check the meter',
          blocks:[{kind:'chart' as const, chartType:'bar' as const, categories:['East','West'],
            series:[{name:'Winter',values:[1,2]},{name:'Summer',values:[3,4]}]}] } })) });
    const zip = openPackage(result.buffer);
    const xml = zip.readAsText('ppt/slides/slide1.xml');
    assert.match(xml, /<p:bg>.*?val="191E25"/);
    const nav = shape(xml, /^Navigation$/), title = shape(xml, /^Headline$/);
    assert.ok(Math.abs(title.y - (canvas === 'compact' ? 0.3375 : 0.45)) < 0.00001);
    assert.ok(nav.y + nav.h <= title.y && nav.links > 0);
    const page = shape(xml, /^Footer page/), name = shape(xml, /^Footer name/);
    const source = shape(xml, /^Footer source/);
    assert.ok(source.y + source.h <= name.y && name.x + name.w < page.x && page.y > 5);
    assert.equal(page.text,'01 / 02');
    assert.equal(source.text,'Utility report');
    assert.match(name.text!,/Electricity costs 1/);
    const chart = zip.getEntries().find(e => /^ppt\/charts\/chart\d+\.xml$/.test(e.entryName))!;
    assert.match(zip.readAsText(chart), /E2B472[\s\S]*9DCBF8/);
  }
});

test('light decks separate readable text from subtle fills and keep earlier styles available', async () => {
  const light = deckColors({});
  assert.equal(light.background, 'FFFFFF');
  assert.ok(contrast(light.band, light.background) < 1.4);
  assert.ok(contrast(light.onBand, light.band) >= 4.5);
  assert.ok(contrast(light.outline, light.background) < 2.5);
  assert.ok(contrast(light.connector, light.background) >= 3);
  assert.equal(deckColors({styleVersion:3}).band, light.accent);
  assert.equal(deckColors({theme:'dark'}).soft, false);
  const bar = chartColors(light, {series:[{}], categories:['A','B'], chartType:'bar'});
  assert.equal(bar.length, 1);
  assert.ok(contrast(bar[0], light.background) >= 3 && contrast(bar[0], light.background) < 5);
  const table = {headers:['Region','Cost'], rows:[['North','21'],['South','35']]};
  for (const exhibit of [false, true]) {
    const {buffer} = await generatePptx({ title:'Regional costs', slides:[exhibit
      ? {type:'exhibit', title:'Costs', exhibit:{version:1, blocks:[{kind:'table', ...table}]}}
      : {type:'table', title:'Costs', tableData:table}] });
    const xml = openPackage(buffer).readAsText('ppt/slides/slide1.xml');
    const header = xml.match(/<a:tr\b[\s\S]*?<\/a:tr>/)?.[0] || '';
    assert.ok(header.includes(light.band) && header.includes(light.onBand));
  }
});

test('editable multi-line charts distinguish series by shade, marker and line pattern', async () => {
  const colors = deckColors({});
  const chart = {chartType:'line' as const, categories:['Jan','Feb','Mar'],
    series:Array.from({length:8}, (_,i) => ({name:'Area '+(i+1), values:[i,9-i,i+2]}))};
  assert.equal(new Set(colors.series.slice(0,8)).size, 8);
  for (const shade of colors.series) assert.ok(contrast(shade, colors.background) >= 3);
  for (const exhibit of [false, true]) {
    const {buffer} = await generatePptx({ title:'Cost trends', slides:[exhibit
      ? {type:'exhibit', title:'Costs', exhibit:{version:1, blocks:[{kind:'chart', ...chart}]}}
      : {type:'chart', title:'Costs', chartData:chart}] });
    const zip = openPackage(buffer);
    const file = zip.getEntries().find(e => /^ppt\/charts\/chart\d+\.xml$/.test(e.entryName))!;
    const doc = new DOMParser().parseFromString(zip.readAsText(file), 'application/xml');
    const lines = Array.from(doc.getElementsByTagName('c:ser'));
    assert.equal(lines.length, 8);
    for (const [i, line] of lines.entries()) {
      const val = (tag:string) => line.getElementsByTagName(tag)[0]?.getAttribute('val');
      assert.equal(val('a:srgbClr'), colors.series[i]);
      assert.equal(val('c:symbol'), ['circle','diamond','square','triangle'][i % 4]);
      assert.equal(val('a:prstDash'), i < 4 ? 'solid' : 'dash');
    }
    assert.equal(doc.getElementsByTagName('c:legend').length, 1);
    const book = zip.getEntries().find(e => e.entryName.endsWith('.xlsx'))!;
    assert.match(openPackage(zip.readFile(book)!).readAsText('xl/worksheets/sheet1.xml'), /<v>0<\/v>/);
  }
});
