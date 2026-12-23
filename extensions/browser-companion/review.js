'use strict';
const el = id => document.getElementById(id);
const statusLine = message => { el('status').textContent = message; };
const main = document.querySelector('main');
const aside = document.querySelector('aside');
let tab, page, doc, grant, destination, timer, stopped = false;
const canvas = el('preview');
const ctx = canvas.getContext('2d');
const masked = document.createElement('canvas');
let selection, start;

// Runs in the extension's isolated world. No form values, cookies or page scripts.
function collect() {
  if (document.querySelector('input[type=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"]')) {
    throw new Error('Private page');
  }
  const excluded = 'input,textarea,select,[contenteditable],iframe,[hidden],[aria-hidden=true i],script,style,noscript';
  const visible = node => !node.closest(excluded) && node.checkVisibility({visibilityProperty:true,opacityProperty:true});
  function read(node,limit,excludeTables = false) {
    const walker = document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
    let value = '';
    while (walker.nextNode() && value.length < limit) {
      const parent = walker.currentNode.parentElement;
      if (parent && visible(parent) && !(excludeTables && parent.closest('table'))) value += ' ' + walker.currentNode.textContent.trim();
    }
    return value.trim().slice(0,limit);
  }
  const tables = [...document.querySelectorAll('table')].filter(visible).slice(0,4).map(table =>
    [...table.rows].filter(visible).slice(0,30).map(row => [...row.cells].slice(0,12).map(cell => read(cell,100))));
  const rects = selector => [...document.querySelectorAll(selector)].flatMap(node =>
    [...node.getClientRects()].filter(r => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth)
      .map(r => r.toJSON()));
  // Keep every table out of the editable text, including tables beyond the review limits.
  return { title:document.title.slice(0,160), text:read(document.body,12000,true), tables, width:innerWidth,height:innerHeight,
    masks:rects(excluded), tableMasks:rects('table, table *') };
}

async function verify(active = false) {
  const current = await chrome.tabs.get(tab.id);
  if (stopped || current.url !== tab.url || current.windowId !== tab.windowId || (active && !current.active)) throw Error();
  const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>location.href});
  if (result.documentId !== doc || result.result !== tab.url) throw Error();
}

function pairing() {
  const url = new URL(el('code').value.trim());
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) ||
      url.pathname !== '/chat' || !/^#pair=[a-f0-9]{48}$/.test(url.hash) || url.username || url.password) throw Error();
  return {origin:url.origin,code:url.hash.slice(6)};
}
el('code').oninput = () => {
  try {
    const pair = pairing();
    el('destination').textContent = 'Confirm this is your assistant server — ' + pair.origin;
    el('share').disabled = false;
  } catch {
    el('destination').textContent = 'Use a fresh pairing link from your own conversation.';
    el('share').disabled = true;
  }
};

async function send(body) {
  const response = await fetch(destination + '/api/browser-sessions/companion', {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)
  });
  if (!response.ok) throw Error();
  return response.json();
}

async function stop() {
  if (stopped) return;
  stopped = true;
  clearInterval(timer);
  main.hidden = aside.hidden = true;
  statusLine('Sharing stopped. Pair again for a new snapshot.');
  if (grant) await send({...grant,action:'stop'}).catch(()=>{});
  if (tab) await chrome.action.setBadgeText({tabId:tab.id,text:''}).catch(()=>{});
}
let proposed;
function activity(message) {
  const line = document.createElement('div');
  line.textContent = new Date().toLocaleTimeString()+' · '+message;
  el('activity').prepend(line);
  while (el('activity').childElementCount > 6) el('activity').lastChild.remove();
}
function showStep(step) {
  proposed = step;
  el('step').hidden = !step;
  if (step) el('proposal').textContent = step.deltaY
    ? 'Scroll '+(step.deltaY>0?'down ':'up ')+Math.abs(step.deltaY)+' pixels on '+new URL(tab.url).origin+'?'
    : 'Bring the shared tab to the foreground?';
}

async function focusSharedTab() {
  await verify();
  await chrome.tabs.update(tab.id,{active:true});
  await chrome.windows.update(tab.windowId,{focused:true});
  await verify(true);
}
el('focus').onclick = () => focusSharedTab().catch(stop);

async function decide(allow) {
  const step = proposed;
  if (!step) return;
  showStep();
  try {
    await verify();
    const result = await send({...grant,action:'decide',token:step.token,allow});
    if (!allow) { activity('Request declined.'); return; }
    if (stopped || result.step?.token !== step.token || step.expires <= Date.now()) throw Error();
    await focusSharedTab();
    if (step.deltaY && Number.isSafeInteger(step.deltaY) && Math.abs(step.deltaY)<=1600) {
      await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[doc]},
        func:y=>window.scrollBy({top:y,behavior:'instant'}),args:[step.deltaY]});
    }
    activity('Request completed. Shared snapshot unchanged.');
  } catch { await stop(); }
}
el('allow').onclick = () => decide(true);
el('decline').onclick = () => decide(false);
el('pause').onclick = stop;
el('stop').onclick = async () => { await stop(); window.close(); };
window.addEventListener('pagehide',()=>{ void stop(); });
chrome.tabs.onRemoved.addListener(id=>{ if (tab?.id === id) void stop(); });
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (tab?.id === id && (change.status === 'loading' || change.url)) void stop();
});

el('capture').onclick = async () => {
  try {
    await verify(true);
    const [before] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect});
    const data = await chrome.tabs.captureVisibleTab(tab.windowId,{format:'jpeg',quality:80});
    await verify(true);
    const [after] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect});
    if (before.documentId !== doc || after.documentId !== doc ||
        JSON.stringify(before.result) !== JSON.stringify(after.result)) throw Error();
    const img = new Image();
    img.src = data;
    await img.decode();
    const scale = Math.min(1,1440/img.width,1100/img.height);
    masked.width = canvas.width = Math.round(img.width*scale);
    masked.height = canvas.height = Math.round(img.height*scale);
    const c = masked.getContext('2d');
    c.drawImage(img,0,0,masked.width,masked.height);
    const {width,height,masks,tableMasks} = before.result;
    const regions = el('includeTables').checked ? masks : masks.concat(tableMasks);
    c.fillStyle='#202d3c';
    const x = masked.width/width, y = masked.height/height;
    for (const r of regions) c.fillRect(r.left*x-3,r.top*y-3,r.width*x+6,r.height*y+6);
    selection = [0,0,masked.width,masked.height];
    ctx.drawImage(masked,0,0);
    el('crop').hidden = false;
  } catch { statusLine('Keep the original tab selected and still before capturing.'); }
};
function discardImage() {
  selection = start = null;
  el('crop').hidden = true;
}
el('discard').onclick = discardImage;
el('includeTables').onchange = () => {
  if (!selection) return;
  discardImage();
  statusLine('Table selection changed. Preview the image again to include it.');
};
function point(e) {
  const r = canvas.getBoundingClientRect();
  return [Math.round((e.clientX-r.left)*canvas.width/r.width), Math.round((e.clientY-r.top)*canvas.height/r.height)];
}
canvas.onpointerdown = e => { start=point(e); canvas.setPointerCapture(e.pointerId); };
canvas.onpointermove = e => {
  if (!start) return;
  const [x,y] = point(e);
  const [l,t,w,h] = [Math.min(x,start[0]),Math.min(y,start[1]),Math.abs(x-start[0]),Math.abs(y-start[1])];
  if (w < 5 || h < 5) return;
  selection = [l,t,w,h];
  ctx.drawImage(masked,0,0);
  ctx.fillStyle='rgba(0,0,0,.65)';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(masked,l,t,w,h,l,t,w,h);
};
canvas.onpointerup = canvas.onpointercancel = () => {start=null;};
function crop() {
  if (!selection) return;
  const [x,y,w,h] = selection;
  const image = document.createElement('canvas');
  image.width = w; image.height = h;
  image.getContext('2d').drawImage(masked,x,y,w,h,0,0,w,h);
  return image.toDataURL('image/jpeg',.75);
}

el('share').onclick = async () => {
  el('share').disabled = true;
  try {
    const pair = pairing();
    destination = pair.origin;
    const permission = new URL(destination);
    if (!await chrome.permissions.request({origins:[permission.protocol+'//'+permission.hostname+'/*']})) throw Error();
    await verify();
    const origin = new URL(tab.url).origin;
    const checked = await send({action:'inspect',code:pair.code,origin});
    if (checked.origin !== origin || !checked.recipient) throw Error();
    if (!checked.images && selection) throw Error();
    if (!confirm('Share the reviewed content from '+origin+' with '+checked.recipient+' on '+destination+'? Only proceed if this is your account.')) {
      el('share').disabled=false;
      return;
    }
    await verify();
    grant = await send({action:'approve',code:pair.code,origin,
      tab:crypto.randomUUID(), title:el('pageTitle').value.trim(), text:el('text').value,tables:el('includeTables').checked?page.tables:[],image:crop()});
    if (stopped) { await send({...grant,action:'stop'}); return; }
    main.hidden = true; aside.hidden = false;
    el('code').value = '';
    await chrome.action.setBadgeText({tabId:tab.id,text:'ON'});
    statusLine('Read-only snapshot shared with '+destination);
    timer = setInterval(async () => {
      try { await verify(); showStep((await send({...grant,action:'pulse'})).step); } catch { await stop(); }
    },6000);
  } catch {
    statusLine('Sharing failed. Check the website policy and pairing link. Try without an image if disabled.');
    el('share').disabled = false;
  }
};

async function init() {
  const nonce = location.hash.slice(1);
  tab = (await chrome.storage.session.get(nonce))[nonce];
  await chrome.storage.session.remove(nonce);
  const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect});
  page = result.result;
  doc = result.documentId;
  await verify();
  el('site').textContent = new URL(tab.url).origin;
  el('pageTitle').value = page.title;
  el('text').value = page.text;
  el('tables').textContent = page.tables.map(rows=>rows.map(row=>row.join(' | ')).join('\n')).join('\n\n');
  el('summary').textContent = 'Review tables ('+page.tables.length+')';
  main.hidden = false;
  statusLine('Nothing has been sent.');
}
init().catch(()=>statusLine('This page cannot be shared. Use a regular page without private fields.'));
