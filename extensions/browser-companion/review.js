'use strict';
const el = id => document.getElementById(id);
const statusLine = message => { el('status').textContent = message; };
const main = document.querySelector('main');
const aside = document.querySelector('aside');
let tab, page, doc, grant, destination, timer, stopped = false;
const canvas = el('preview');
const ctx = canvas.getContext('2d');
const masked = document.createElement('canvas');
let selection, start, research, controller, marketplace = false;

// Runs in the extension's isolated world. No form values, cookies or page scripts.
function collect() {
  if (document.querySelector('input[type=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"]')) return null;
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
// Only the server origin is remembered. Never put a pairing secret in
// extension storage, the page DOM, a navigation URL or the clipboard.
let assistantOrigin = 'https://ai.abhirup.app';
function showDestination() {
  el('chat').href = assistantOrigin+'/chat';
  el('destination').textContent = 'Find my latest request on '+assistantOrigin;
  el('share').disabled = false;
}
el('code').oninput = () => {
  if (!el('code').value.trim()) return showDestination();
  try {
    el('destination').textContent = 'Use private link for '+pairing().origin;
    el('share').disabled = false;
  } catch {
    el('destination').textContent = 'Use a fresh pairing link or clear it for automatic pairing.';
    el('share').disabled = true;
  }
};

// Run only on the app's own top-level /chat page in Chrome's isolated world.
// The server authenticates the account. Do not send the reviewed site or
// any content in this lookup, or read the chat DOM or cookies.
async function findRequest(server) {
  const url = new URL(server);
  const chats = await chrome.tabs.query({url:url.protocol+'//'+url.hostname+'/chat*'});
  const chat = chats.find(t=>!t.incognito && t.url && t.url.split(/[?#]/)[0]===server+'/chat');
  if (!chat) return;
  const [result] = await chrome.scripting.executeScript({
    target:{tabId:chat.id},args:[server],
    func:async expected=>{
      if (location.origin!==expected || location.pathname!=='/chat') return null;
      const response = await fetch(expected+'/api/browser-sessions/desktop',{
        method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'findPair'}),
        signal:AbortSignal.timeout(8000)
      });
      return response.ok ? await response.json() : null;
    }
  });
  const pair = result?.result;
  if (!pair || !Number.isFinite(pair.until) || !/^[a-f0-9]{48}$/.test(pair.code) || !/^[a-f0-9]{8}$/.test(pair.reference)) return;
  return pair;
}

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
  controller?.abort();
  el('research').hidden = true;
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
    if (result.step.deltaY !== step.deltaY) throw Error();
    if (step.deltaY === 0) await focusSharedTab();
    else await verify();
    if (step.deltaY && Number.isSafeInteger(step.deltaY) && Math.abs(step.deltaY)<=1600) {
      await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[doc]},
        func:y=>window.scrollBy({top:y,behavior:'instant'}),args:[step.deltaY]});
    }
    activity(step.deltaY ? 'Scrolled '+step.deltaY+' pixels. Shared snapshot unchanged.' : 'Tab focused.');
  } catch { await stop(); }
}
el('allow').onclick = () => decide(true);
el('decline').onclick = () => decide(false);
el('pause').onclick = stop;
el('stop').onclick = async () => { await stop(); window.close(); };
window.addEventListener('pagehide',()=>{ void stop(); });
chrome.tabs.onRemoved.addListener(id=>{ if (tab?.id === id) void stop(); });
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (tab?.id === id && (change.status === 'loading' || change.url) && !research?.accepts(change)) void stop();
});

el('capture').onclick = async () => {
  try {
    await verify(true);
    const [before] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect});
    if (!before.result || before.documentId !== doc) throw Error();
    const data = await chrome.tabs.captureVisibleTab(tab.windowId,{format:'jpeg',quality:80});
    await verify(true);
    const [after] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect});
    if (!after.result || after.documentId !== doc ||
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
  el('share').disabled = el('run').disabled = true;
  try {
    const manual = el('code').value.trim() ? pairing() : null;
    el('code').disabled = true;
    destination = manual?.origin || assistantOrigin;
    const permission = new URL(destination);
    if (!await chrome.permissions.request({origins:[permission.protocol+'//'+permission.hostname+'/*']})) throw Error();
    await verify();
    const origin = new URL(tab.url).origin;
    const pair = manual || await findRequest(destination).catch(()=>null);
    if (!pair || (!manual && pair.origin && pair.origin!==origin)) {
      statusLine(pair ? 'The latest chat request is for another website. Use the link from the intended chat.' :
        'No matching request found. Open AI Assistant chat in this browser and sign in, then retry or use a private link.');
      return;
    }
    await verify();
    const inspect = () => send({action:'inspect',code:pair.code,origin});
    let checked = await inspect();
    if (checked.pending) {
      statusLine('Approve temporary website access in your AI Assistant chat. No page content sent.');
      const deadline = Math.min(pair.until || checked.until || Infinity, Date.now()+15*60_000);
      while (checked.pending && Date.now()<deadline) {
        await new Promise(resolve=>setTimeout(resolve,2000));
        await verify();
        checked = await inspect();
      }
    }
    if (checked.origin !== origin || !checked.recipient) throw Error();
    if (!checked.images && selection) throw Error();
    const until = checked.temporary==='once' ? ' One task, up to five minutes.' : checked.expires ? ' Access ends by '+new Date(checked.expires).toLocaleTimeString()+'.' : '';
    const reference = manual ? '' : 'Match pairing '+pair.reference+' in your chat. ';
    if (!confirm(reference+'Share the reviewed content from '+origin+' with '+checked.recipient+' on '+destination+'?'+until+' Only proceed if this is your account.')) {
      statusLine('Sharing cancelled. Nothing sent.');
      return;
    }
    await verify();
    grant = await send({action:'approve',code:pair.code,origin,marketplace,
      tab:crypto.randomUUID(), title:el('pageTitle').value.trim(), text:el('text').value,tables:el('includeTables').checked?page.tables:[],image:crop()});
    if (stopped) { await send({...grant,action:'stop'}); return; }
    el('research').hidden = main.hidden = true; aside.hidden = false;
    el('code').value = '';
    await chrome.storage.local.set({assistantOrigin:destination}).catch(()=>{});
    await chrome.action.setBadgeText({tabId:tab.id,text:'ON'});
    statusLine('Read-only snapshot shared with '+destination+'. Access ends by '+new Date(grant.expires).toLocaleTimeString()+'.');
    let polling = false;
    timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        await verify();
        const {step} = await send({...grant,action:'pulse'});
        if (stopped) return;
        showStep(step);
        if (step && el('autoScroll').checked && Number.isSafeInteger(step.deltaY) &&
            step.deltaY !== 0 && Math.abs(step.deltaY)<=1600 && step.expires>Date.now()) await decide(true);
      } catch { await stop(); }
      finally { polling = false; }
    },6000);
  } catch {
    if (!stopped) statusLine('Access denied or expired. Check your chat, website policy and pairing link.');
  } finally {
    if (!grant && !stopped) el('code').disabled = el('share').disabled = el('run').disabled = false;
  }
};

el('cancel').onclick = () => {
  controller?.abort();
  el('cancel').hidden = true;
  statusLine('Search stopped. Nothing shared. Reopen the companion on your results to retry.');
};
el('run').onclick = async () => {
  const inputs = ['fromYear','toYear','limit'].map(el);
  if (!inputs.every(input => input.reportValidity())) return;
  const [from,to,limit] = inputs.map(input=>input.valueAsNumber);
  if (from > to) return statusLine('Check your year range.');
  if (stopped || research || grant || !marketResults(tab.url)) return;
  controller = new AbortController();
  const log = message => {
    const line = document.createElement('li');
    line.textContent = message;
    el('log').append(line);
    el('log').scrollTop = el('log').scrollHeight;
  };
  el('plan').hidden = main.hidden = true;
  el('cancel').hidden = false;
  discardImage();
  el('extras').hidden = true;
  el('includeTables').checked = false;
  el('text').value = '';
  el('share').disabled = true;
  statusLine('Searching in this tab. Nothing has been shared.');
  try {
    await verify();
    research = marketplaceSession(tab,doc,log,controller.signal);
    const text = await searchMarketplace({from:from||0,to:to||Infinity,filtered:!!(from||to),limit,
      nassau:el('area').value==='nassau'},research);
    const result = research.final();
    tab.url = result.url;
    doc = result.documentId;
    research = undefined;
    await verify();
    if (controller.signal.aborted) return;
    marketplace = true;
    el('text').maxLength = 64000;
    if (text.length > el('text').maxLength) throw Error('Too much evidence. Retry with fewer listings.');
    el('code').oninput();
    page = {tables:[]};
    el('pageTitle').value = 'Marketplace listing comparison';
    el('text').rows = 16;
    el('text').value = text;
    main.hidden = false;
    statusLine('Review the listings below, then choose Share reviewed snapshot. Nothing has been shared.');
  } catch (error) {
    if (!stopped && !controller.signal.aborted) statusLine('Search ended. Nothing shared. '+error.message);
  } finally {
    research = undefined;
    el('cancel').hidden = true;
  }
};

async function init() {
  const saved = (await chrome.storage.local.get('assistantOrigin')).assistantOrigin;
  if (saved) {
    const url = new URL(saved);
    if (url.origin===saved && (url.protocol==='https:' ||
        (url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname)))) assistantOrigin = saved;
  }
  showDestination();
  const nonce = location.hash.slice(1);
  tab = (await chrome.storage.session.get(nonce))[nonce];
  await chrome.storage.session.remove(nonce);
  const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:collect});
  page = result.result;
  doc = result.documentId;
  await verify();
  el('site').textContent = new URL(tab.url).origin;
  if (marketResults(tab.url)) el('research').hidden = false;
  if (!page) {
    if (!marketResults(tab.url)) throw Error();
    statusLine('Only listing collection is available. Close any sign-in prompt yourself before starting.');
    return;
  }
  el('pageTitle').value = page.title;
  el('text').value = page.text;
  el('tables').textContent = page.tables.map(rows=>rows.map(row=>row.join(' | ')).join('\n')).join('\n\n');
  el('summary').textContent = 'Review tables ('+page.tables.length+')';
  main.hidden = false;
  statusLine('Nothing has been sent.');
}
init().catch(()=>statusLine('This page cannot be shared. Use a regular page without private fields.'));
