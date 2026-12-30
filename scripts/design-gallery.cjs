// Build an offline illustrated catalog from the actual exported PowerPoint PDFs.
const fs = require('node:fs'),
  path = require('node:path');
const { reviewPageImages } = require('../src/lib/artifact-preview/validation');
const dir = path.resolve(process.argv[2] || 'artifacts/design-library');
const read = (name) => fs.readFileSync(path.join(dir, name));
const packs = JSON.parse(read('catalog.json'));
const order = ['proposal', 'executive', 'consulting'];
const names = { proposal: 'Government proposal', executive: 'Executive', consulting: 'Consulting' };
async function main() {
  const items = [];
  for (const k of order) {
    const p = packs.find((pack) => pack.family === k);
    const images = await reviewPageImages(read(k + '-normal.pdf'), new AbortController().signal, true);
    const pages = p.layouts.flatMap(({ additionalExamples = [], ...layout }) => [
      layout,
      ...additionalExamples.map((examples) => ({ ...layout, examples })),
    ]);
    if (images.length !== pages.length) throw Error('Incomplete gallery');
    pages.forEach((layout, i) => items.push({ ...layout, number: i + 1, image: images[i] }));
  }
  const schedules = JSON.parse(read('gantt.json'));
  const rendered = await reviewPageImages(read('gantt.pdf'), new AbortController().signal, true);
  if (rendered.length !== schedules.length) throw Error('Incomplete Gantt examples');
  const { examples, ...base } = packs
    .find((p) => p.family === 'proposal')
    .layouts.find((d) => d.id === 'project-timeline');
  items.push({ ...base, number: 2, extra: true, image: rendered[1], examples: { normal: schedules[1] } });
  const html =
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PowerPoint design library</title>' +
    '<style>*{box-sizing:border-box}body{margin:auto;max-width:1540px;background:#f5f6f8;color:#192a36;font:16px/1.45 system-ui;padding:4vw}header{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}h1{font-weight:650;font-size:clamp(30px,4vw,51px);letter-spacing:-.045em;line-height:1.1;margin:8px 0 16px}p{margin:6px 0;color:#51606d}small{font-size:12px;font-weight:650;text-transform:uppercase;letter-spacing:.12em;color:#386659}nav{display:flex;gap:8px;flex-wrap:wrap;margin:24px 0}button,input{border-radius:8px;padding:10px 15px;border:1px solid #d5dce0;background:white;font:inherit;color:inherit}button{cursor:pointer}button:hover,button[aria-pressed=true]{background:#152f3a;color:#fff}input{max-width:100%;margin-left:auto}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(340px,100%),1fr));gap:22px}main button{padding:0;overflow:hidden;text-align:left}main span{display:block;padding:11px 15px;font-size:14px;font-weight:600}img{display:block;width:100%;height:auto}dialog{width:min(1220px,96vw);max-height:96vh;border:0;padding:18px;border-radius:14px}dialog img{max-height:68vh;object-fit:contain;margin:12px auto}dialog::backdrop{background:#0c202cde}pre{overflow:auto;font-size:13px;max-height:45vh}summary{cursor:pointer}#go{display:flex;gap:8px;flex-wrap:wrap}#title{font-weight:650}a{color:#165d55}#count{font-size:15px} @media(max-width:700px){input{margin-left:0;width:100%}nav button{font-size:14px}dialog{padding:10px}}</style>' +
    '<header><div><small>AI Assistant &nbsp; / &nbsp; Design library</small><h1>PowerPoint templates</h1><p>Explore ' + packs.reduce((n,p) => n + p.layouts.length,0) + ' editable layouts in ' + items.length + ' examples. The three sample presentations use fictional people, clients and figures.</p></div><div id="count"></div></header>' +
    '<nav id="nav"><input type="search" id="find" placeholder="Find a layout or topic" aria-label="Search templates"></nav><main id="grid"></main>' +
    '<dialog id="preview"><header><span id="title"></span><div id="go"><button id="prev">Previous</button><button id="next">Next</button><button id="close">Close</button></div></header><img id="slide" alt=""><p id="meta"></p><p id="brief"></p><details><summary>Definition and example content</summary><pre id="spec"></pre></details></dialog>' +
    '<script>const items=' +
    JSON.stringify(items).replaceAll('<', '\\u003c') +
    ',names=' +
    JSON.stringify(names) +
    ';\n' +
    '(' +
    gallery.toString() +
    ')()</script></html>';
  fs.writeFileSync(path.join(dir, 'gallery.html'), html);
}
function gallery() {
  const el = (id) => document.getElementById(id);
  const cats = { all: 'All examples', ...names, gantt: 'Gantt charts' };
  let family = 'all',
    page = 0,
    visible = [];
  function show(n) {
    page = (n + visible.length) % visible.length;
    const { image, examples, number, ...d } = visible[page];
    el('title').textContent =
      (d.extra ? 'Gantt charts' : names[d.family]) + '  /  ' + number + '   ' + examples.normal.title;
    el('slide').src = 'data:image/jpeg;base64,' + image;
    el('slide').alt = examples.normal.title;
    el('meta').textContent = d.id + '   ·   ' + d.kind + '   ·   ' + d.tags.map((t) => names[t]).join(', ');
    el('brief').textContent = examples.normal.speakerNotes.split('\n')[0];
    el('spec').textContent = JSON.stringify({ ...d, examples }, null, 2);
    if (!el('preview').open) el('preview').showModal();
  }
  function refresh() {
    const q = el('find').value.trim().toLowerCase();
    visible = items.filter(
      (d) =>
        (family === 'all' ||
          (family === 'gantt' ? d.examples.normal.timelineData?.gantt : !d.extra && family === d.family)) &&
        [
          d.id.replaceAll('-', ' '),
          d.kind,
          d.examples.normal.title,
          d.examples.normal.description,
          d.examples.normal.timelineData?.gantt && 'Gantt',
          d.examples.normal.iconGridData?.items.map((i) => i.title).join(' '),
        ]
          .join(' ')
          .toLowerCase()
          .includes(q),
    );
    el('count').textContent = visible.length + ' of ' + items.length + ' examples';
    el('grid').replaceChildren();
    for (const b of el('nav').querySelectorAll('button'))
      b.setAttribute('aria-pressed', String(b.dataset.family === family));
    visible.forEach((d, i) => {
      const b = document.createElement('button'),
        img = new Image(),
        caption = document.createElement('span');
      img.src = 'data:image/jpeg;base64,' + d.image;
      img.alt = d.examples.normal.title;
      caption.textContent =
        String(d.number).padStart(2, '0') +
        '   /   ' +
        (d.id === 'delivery-phase' || d.examples.normal.timelineData?.gantt
          ? d.examples.normal.title
          : d.id
              .replaceAll('-', ' ')
              .replace(/^./, (s) => s.toUpperCase())
              .replace(/\bcv\b/gi, 'CV')
              .replace(/\bkpis\b/gi, 'KPIs'));
      b.append(img, caption);
      b.onclick = () => show(i);
      el('grid').append(b);
    });
  }
  for (const [k, v] of Object.entries(cats)) {
    const b = document.createElement('button');
    b.textContent = v;
    b.dataset.family = k;
    b.onclick = () => {
      family = k;
      refresh();
    };
    el('nav').insertBefore(b, el('find'));
  }
  el('find').oninput = refresh;
  el('next').onclick = () => show(page + 1);
  el('prev').onclick = () => show(page - 1);
  el('close').onclick = () => el('preview').close();
  el('preview').onkeydown = (e) => {
    if (e.key === 'ArrowLeft') show(page - 1);
    if (e.key === 'ArrowRight') show(page + 1);
  };
  refresh();
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
