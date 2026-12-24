import { boardScript } from './board';
import { compactBlockRows, drawingScript } from '../../../diagram-gen/drawing';
import { mermaidInitConfigJson } from '../../../diagram-gen/mermaid-config';

// All assets are local. Keep the server SVG usable with JavaScript disabled.
// The bundled Mermaid library is only needed for fallback and alternate layout.
export function diagramViewerScript() {
  return String.raw`
(() => {
  const prepare = ${drawingScript()};
  const enableBoard = ${boardScript()};
  const engine = window.mermaid;
  if (engine) engine.initialize(${mermaidInitConfigJson()});
  let serial = 0;
  async function draw(code, width) {
    if (!engine || code.length > 100000 || /%%\s*\{|^\s*---|^\s*click\b/im.test(code))
      throw Error('Diagram unavailable');
    const {svg} = await engine.render('offline-diagram-' + (++serial), code);
    const template = document.createElement('template');
    template.innerHTML = prepare(svg, code, width).svg;
    return template.content.firstElementChild;
  }
  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function download(svg, png) {
    const copy = svg.cloneNode(true);
    const {width, height} = copy.viewBox.baseVal;
    copy.style.cssText = '';
    copy.setAttribute('width', width);
    copy.setAttribute('height', height);
    const xml = new XMLSerializer().serializeToString(copy);
    if (!png) return save(new Blob([xml], {type:'image/svg+xml'}), 'diagram.svg');
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    await img.decode();
    const canvas = document.createElement('canvas');
    const scale = Math.min(2, 4096 / Math.max(width,height));
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    if (!blob) throw Error('Cannot export image');
    save(blob, 'diagram.png');
  }
${mountScript}  window.renderMermaidDiagrams = () => {
    document.querySelectorAll('.diagram-svg-container').forEach(mount);
    document.querySelectorAll('.mermaid[data-mermaid-source]').forEach(async block=>{
      if (block.dataset.started) return;
      block.dataset.started='1';
      const code = new TextDecoder().decode(Uint8Array.from(atob(block.dataset.mermaidSource), c=>c.charCodeAt(0)));
      const pre = document.createElement('pre');
      pre.textContent = code;
      try {
        const svg = await draw(code);
        const details = document.createElement('details');
        details.className='diagram-source';
        const summary = document.createElement('summary');
        summary.textContent='Diagram source';
        details.append(summary,pre);
        block.after(details);
        block.className='diagram-svg-container';
        block.replaceChildren(svg);
        mount(block);
      } catch {
        block.replaceChildren('Diagram unavailable. Source follows.',pre);
      }
    });
  };
  window.renderMermaidDiagrams();
})();
`;
}

// Reuse the same viewport in new exports and the sandboxed preview of
// earlier exports. Leave the original file, diagram sources and SVGs intact.
const mountScript = String.raw`  function mount(box) {
    const initial = box.querySelector('svg');
    if (!initial || !initial.viewBox.baseVal.width || box.dataset.ready) return;
    box.dataset.ready = '1';
    const disclosure = box.nextElementSibling?.querySelector('pre');
    const source = disclosure?.textContent || '';
    const fixed = /^\s*%%\s+layout\s+(fixed|original)\s*$/im.test(source);
    const adaptive = initial.hasAttribute('data-workflow') && /^(?:flowchart|graph)\s+(?:TD|TB)\b/i.test(source);
    let layoutWidth = 0, layout = initial, original, requesting = false;
    let reflow = engine && !fixed && /^(?:flowchart|graph)\s+LR\b/i.test(source)
      && !/^\s*(?:direction|subgraph)\b/im.test(source);
    const frame = document.createElement('div');
    frame.className = 'diagram-viewer';
    const controls = document.createElement('div');
    controls.className = 'diagram-actions';
    const status = document.createElement('span');
    status.setAttribute('role','status');
    box.before(frame);
    frame.append(controls, box, status);
    box.tabIndex = 0;
    box.setAttribute('role','region');

    const toggle = (label, title, action) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.setAttribute('aria-label',title);
      b.onclick = action;
      controls.append(b);
      return b;
    };
    const initialWidth = initial.viewBox.baseVal.width;
    let svg = initial, alternate, pending = false, keep = false, scale = 1, mode = 'fit';
    function resize() {
      const width = box.clientWidth;
      if (!width) return;
      const narrow = reflow && width < initialWidth * .875;
      direction.hidden = !narrow && !(adaptive && engine && !fixed);
      if (adaptive && layoutWidth !== width) {
        layoutWidth = width;
        const template = document.createElement('template');
        template.innerHTML = prepare(initial.outerHTML,source,width).svg;
        layout = template.content.firstElementChild;
      }
      if (adaptive && keep && !original && !requesting) {
        requesting = true;
        draw(source,0).then(result => { original=result; resize(); }).catch(() => {keep=false;direction.hidden=true;});
      }
      if (narrow && !keep && !alternate && !pending) {
        pending = true;
        draw(source.replace(/^((?:flowchart|graph)\s+)LR\b/i, '$1TD'),width).then(result => {
          alternate = result;
          resize();
        }).catch(() => { reflow=false; direction.hidden = true; });
      }
      const next = (narrow && !keep && alternate) || (keep && original) || layout;
      if (svg !== next) { svg = next; box.replaceChildren(svg); }
      const view = svg.viewBox.baseVal;
      // Reserve room for the toolbar even when it wraps in a narrow dialog.
      if (!dialog.open) box.style.maxHeight = '';
      const heightLimit = Math.max(1, Math.floor(Math.min(
        dialog.open ? innerHeight * .96 : (parseFloat(getComputedStyle(box).maxHeight) || innerHeight * .68),
        (dialog.open ? innerHeight * .96 : innerHeight) - controls.offsetHeight - 36
      )));
      if (dialog.open) box.style.maxHeight = heightLimit + 'px';
      const fit = Math.min(width / view.width, heightLimit / view.height, 1);
      if (mode === 'fit') scale = fit;
      if (mode === 'large') scale = Math.max(1, width * 1.35 / view.width);
      const pan = scale > fit;
      box.style.cursor = pan ? 'grab' : 'auto';
      box.setAttribute('aria-label', pan ? 'Diagram. Use arrow keys to scroll.' : 'Diagram');
      status.textContent = pan && !dialog.open ? 'Choose Fit to see the whole diagram.' : '';
      zoomOut.disabled = scale <= .25;
      zoomIn.disabled = scale >= 5;
      svg.style.cssText = 'display:block;max-width:none;margin:auto;width:' + (view.width*scale) + 'px;height:' + (view.height*scale) + 'px';
      fitButton.textContent = mode === 'fit' ? 'Enlarge' : 'Fit';
      fitButton.setAttribute('aria-label',fitButton.textContent + ' diagram');
      direction.textContent = keep ? 'Reflow' : 'Original';
    }
    function setMode(value) { mode=value; resize(); box.scrollTo(0,0); }
    function zoom(delta) {
      scale = Math.max(Math.min(.25, scale), Math.min(5, scale + delta));
      mode='manual';
      resize();
    }
    const zoomOut = toggle('−','Zoom out',()=>zoom(-.25));
    const zoomIn = toggle('+','Zoom in',()=>zoom(.25));
    const fitButton = toggle('Enlarge','Enlarge diagram',()=>setMode(fitButton.textContent === 'Fit'?'fit':'large'));
    fitButton.className = 'diagram-zoom';
    const dialog = document.createElement('dialog');
    dialog.className = 'diagram-dialog';
    dialog.style.margin = 'auto';
    const expand = toggle('⛶','Full screen',()=>{
      if (dialog.open) return dialog.close();
      frame.before(dialog);
      dialog.append(frame);
      dialog.showModal();
      expand.textContent='Close';
      expand.setAttribute('aria-label','Close full screen');
      setMode('fit');
      expand.focus();
    });
    dialog.onclose = () => {
      dialog.replaceWith(frame);
      expand.textContent='⛶';
      expand.setAttribute('aria-label','Full screen');
      setMode('fit');
      expand.focus();
    };
    const more = document.createElement('details');
    more.className = 'diagram-options';
    const summary = document.createElement('summary');
    summary.textContent = '•••';
    summary.setAttribute('aria-label','Diagram options');
    const menu = document.createElement('div');
    more.append(summary, menu);
    controls.append(more);
    more.onkeydown = e => { if(e.key==='Escape'){ e.stopPropagation(); e.preventDefault(); more.open=false; summary.focus(); } };
    more.onfocusout = e => { if(!more.contains(e.relatedTarget)) more.open=false; };
    for (const kind of ['SVG','PNG']) menu.append(toggle('Download '+kind,'Download '+kind,()=>{
      more.open = false;
      summary.focus();
      status.textContent='';
      download(svg,kind==='PNG').catch(()=>{ status.textContent='Download unavailable. Try SVG.'; });
    }));
    const direction = toggle('Original','Switch flow direction',()=>{ keep=!keep; more.open=false; summary.focus(); setMode('fit'); });
    menu.append(direction);
    if (engine && disclosure && /^kanban\b/.test(source)) {
      enableBoard(frame,disclosure,async code=>{
        const next=await draw(code,box.clientWidth);
        if(!next?.viewBox?.baseVal?.width) throw Error('Missing board');
        layout=next;
        resize();
      });
    }
    new ResizeObserver(resize).observe(box);
    // An iframe can grow vertically while the previous drawing stays short.
    window.addEventListener('resize', resize);
    resize();
    let drag;
    box.onpointerdown = e => {
      if (mode === 'fit' || e.pointerType !== 'mouse' || e.button !== 0) return;
      box.setPointerCapture(e.pointerId);
      drag=[box.scrollLeft+e.clientX,box.scrollTop+e.clientY];
    };
    box.onpointermove = e => { if(drag) box.scrollTo(drag[0]-e.clientX,drag[1]-e.clientY); };
    box.onlostpointercapture = () => { drag=null; };
  }
`;

export function upgradeDiagramPreview(html: string): string {
  const legacy = html.indexOf("let svg = initial, alternate, pending = false, keep = false, scale = 1, mode = 'read';");
  if (legacy < 0) return html;
  const start = html.lastIndexOf('  function mount(box) {', legacy);
  const end = html.indexOf('  window.renderMermaidDiagrams = () => {', legacy);
  if (start < 0 || end < 0 || end - start > 16000 || /<\/?script\b/i.test(html.slice(start, end))) return html;
  const repair = `document.querySelectorAll('.diagram-svg-container > svg').forEach(((__name)=>(${compactBlockRows.toString()}))((f)=>f));\n`;
  return html.slice(0, start) + repair + mountScript + html.slice(end);
}
