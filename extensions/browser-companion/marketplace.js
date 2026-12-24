'use strict';

// Only result pages and canonical item routes participate. Keep the toolbar's
// activeTab scope throughout. No new host permission or remote action selector.
const marketOrigin = 'https://www.facebook.com';
const nassauVehicles = marketOrigin + '/marketplace/108293835866657/vehicles/?exact=false&radius=65';

function marketResults(url) {
  const u = new URL(url);
  return u.origin === marketOrigin && !u.username && !u.password &&
    /^\/marketplace(?:\/(?:(?:[\w-]+\/)?(?:search|vehicles|category\/vehicles)|\d+))?\/?$/.test(u.pathname);
}

// Serialized by Chrome into the isolated world. Return links or a bounded
// listing excerpt only. Never return the entire page or login dialog.
function readMarketplace(expected, kind) {
  if (location.href !== expected) return {blocked:'The Marketplace address changed. Reopen the companion on your results.'};
  const visible = node => !node.closest('form,nav,[role=navigation],[hidden],[aria-hidden=true],textarea,select,[contenteditable]') &&
    node.checkVisibility({visibilityProperty:true,opacityProperty:true}) && node.getClientRects().length > 0;
  const all = selector => Array.from(document.querySelectorAll(selector)).filter(visible);
  // Facebook can pre-mount hidden challenges and autofill controls. Inspect
  // presence and layout only. Never read form values or frame contents.
  const displayed = node => !node.closest('[hidden],[inert]') &&
    node.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
    node.clientWidth > 0 && node.clientHeight > 0;
  const hasControl = (selector,root=document) => Array.from(root.querySelectorAll(selector)).some(displayed);
  if (hasControl('input[autocomplete~="one-time-code" i],input[autocomplete^="cc-" i]')) {
    return {blocked:'A verification or payment field is visible. Finish privately and restart.'};
  }
  if (hasControl('iframe[src*="captcha" i]')) {
    return {blocked:'A verification frame is visible. Check Facebook in your tab and restart.'};
  }
  for (const dialog of document.querySelectorAll('[role=dialog],dialog,[role=alertdialog]')) {
    if (!displayed(dialog) && !hasControl('input[type=password]',dialog)) continue;
    if (/security check|verify your identity|captcha/i.test(dialog.innerText)) {
      return {blocked:'A security dialog is visible. Complete verification privately and restart.'};
    }
    if (hasControl('input[type=password]',dialog) || /log in to continue/i.test(dialog.innerText)) {
      return {blocked:'A sign-in dialog is visible. Close it yourself to continue or sign in privately and restart.',optional:true};
    }
  }
  if (kind === 'scroll') {
    const card = all('a[href*="/marketplace/item/"]')[0];
    let parent = card?.parentElement;
    while (parent && !(parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY))) {
      parent = parent.parentElement;
    }
    const scroller = parent || document.scrollingElement;
    const before = scroller?.scrollTop;
    (parent || window).scrollBy({top:Math.min(1500, parent?.clientHeight || innerHeight),behavior:'instant'});
    return {moved:scroller?.scrollTop!==before};
  }
  if (kind === 'results') {
    const cards = [];
    for (const link of all('a[href*="/marketplace/item/"]')) {
      let url;
      try { url = new URL(link.href); } catch { continue; }
      const id = url.pathname.match(/^\/marketplace\/item\/(\d{1,24})\/?$/)?.[1];
      if (!id || url.origin !== location.origin || url.username || url.password) continue;
      cards.push({url:location.origin+'/marketplace/item/'+id+'/',card:(link.innerText || link.ariaLabel || '').slice(0,260)});
      if (cards.length >= 500) break;
    }
    return {cards};
  }
  // Do not expand arbitrary links, forms or unrelated recommendations.
  const headings = all('h1,[role=heading][aria-level="1"]').filter(h => !h.closest('a,[role=banner]'));
  const title = headings.find(h => h.innerText.trim() && !/^(Marketplace|Facebook)$/i.test(h.innerText.trim()));
  if (!title) return {};
  const root = title.closest('[role=main],main,[role=dialog]') || document.body;
  const lines = [];
  const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let started = false, length = 0;
  while (walker.nextNode() && length < 4000) {
    const node = walker.currentNode.parentElement;
    if (title.contains(node)) started = true;
    if (!started || !node || !visible(node) || node.closest('script,style,noscript,[role=banner],a,button,[role=button]')) continue;
    const value = walker.currentNode.textContent.trim();
    if (/^(?:seller information|seller details|related listings|today.s picks|more like this|send seller a message|location is approximate)/i.test(value)) break;
    if (value) { lines.push(value); length += value.length; }
  }
  const excerpt = lines.join('\n');
  if (!/listed |seller.s description|^details$|^condition$|location is approximate/im.test(excerpt)) return {};
  if (kind === 'expand') {
    const matchesDescription = element => {
      const parent = element.parentElement;
      const text = (/^…\s*See more$/i.test(parent.innerText.trim()) ? parent.parentElement : parent).innerText.trim();
      return text.length > 20 && excerpt.includes(text.slice(0,14));
    };
    const button = all('[role=button],button').find(b => root.contains(b) && !b.closest('a,form') &&
      (title.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      /^see more$/i.test(b.innerText.trim()) && matchesDescription(b));
    if (button && !button.form) { button.click(); return {expanded:true}; }
  }
  return {title:title.innerText.trim().slice(0,140),excerpt};
}

function listingYear(text) {
  const match = text.split('\n').map(line => line.trim()).find(line => /^(?:19|20)\d\d\s+[a-z]/i.test(line));
  return match ? Number(match.slice(0,4)) : null;
}

function listingEvidence(item, page) {
  const clean = value => value.replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi,'[email]')
    .replace(/(?<![\d,.])(?:\+?1[\s.-]?)?(?:\(?242\)?[\s.-]?)?\d{3}[-. ]?\d{4}\b/g,'[phone]')
    .replace(/https?:\/\/\S+/g,'[external link]').replace(/\s+/g,' ').trim();
  const excerpt = clean(page.excerpt);
  const limited = (text,max) => text.length > max ? text.slice(0,max-12)+' [truncated]' : text;
  const mileage = excerpt.match(/\b[\d,.]+\s*(?:km|kilomet(?:re|er)s?|mi|miles)\b/i)?.[0];
  const fields = [
    item.url, 'Title: '+limited(clean(page.title),140), 'Card: '+limited(clean(item.card),170),
    'Mileage mentioned: '+(mileage?.slice(0,35) || 'unknown'),
    'Listing: '+(limited(excerpt,690) + (excerpt.includes('…') ? ' [possibly incomplete]' : ''))
  ];
  return fields.join('\n');
}

async function searchMarketplace(plan, session) {
  if (!Number.isInteger(plan.limit) || plan.limit<1 || plan.limit>50) throw Error('Choose 1 to 50 visits.');
  const {read, navigate, log, check} = session;
  const inRange = year => !year || (year >= plan.from && year <= plan.to);
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function waitFor(kind) {
    let prompted = false;
    for (let n=0; n<16; n++) {
      const result = await read(kind);
      if (result.blocked) {
        if (!result.optional || n === 15) throw Error(result.blocked);
        if (!prompted) log(result.blocked);
        prompted = true;
        await pause(500);
        continue;
      }
      if (result.cards?.length || result.excerpt || result.expanded) return result;
      await pause(500);
    }
    return {};
  }
  if (plan.nassau) await navigate(nassauVehicles);
  const cards = new Map();
  const scrollLimit = Math.max(3, Math.ceil(plan.limit/2));
  let unchanged = 0;
  const seen = new Set();
  for (let pass=0; pass<=scrollLimit; pass++) {
    check();
    let moved = false;
    if (pass) {
      log('Scrolling results '+pass+' of '+scrollLimit);
      const scroll = await read('scroll');
      if (scroll.blocked) throw Error(scroll.blocked);
      moved = scroll.moved;
      await pause(1000);
    }
    const results = await waitFor('results');
    const before = seen.size;
    for (const item of results.cards || []) {
      seen.add(item.url);
      const year = listingYear(item.card);
      if (inRange(year) && (year || !cards.has(item.url))) cards.set(item.url,{...item,year});
    }
    unchanged = !moved && seen.size===before ? unchanged+1 : 0;
    const known = [...cards.values()].filter(item => item.year).length;
    if (!results.cards || unchanged>=3 || (plan.filtered ? known : cards.size)>=plan.limit) break;
  }
  const queue = [...cards.values()].sort((a,b) => Number(!!b.year)-Number(!!a.year)).slice(0,plan.limit);
  if (!queue.length) throw Error('No eligible visible links. Check the location, sign-in and filters before retrying.');
  const rows = [];
  let skipped = 0;
  for (const item of queue) {
    check();
    log('Opening '+(rows.length+skipped+1)+' of '+queue.length+' · '+item.url.split('/').at(-2));
    await navigate(item.url);
    let page = await waitFor('expand');
    if (page.expanded) {
      await pause(500);
      page = await waitFor('detail');
    }
    const year = page.title && listingYear(page.title);
    if (!page.excerpt || !inRange(year) || (plan.filtered && !year)) {
      skipped++;
      log(page.excerpt ? 'Skipped · year outside range or unconfirmed' : 'Skipped · details unavailable');
    } else {
      rows.push(listingEvidence(item,page));
      log('Collected · listing '+item.url.split('/').at(-2));
    }
    await pause(600);
  }
  check();
  if (!rows.length) throw Error('No readable listings matched. Try different filters or check the page layout.');
  const header = 'Marketplace · '+new Date().toISOString()+' · '+rows.length+' of '+queue.length+
    ' visited listings. Unverified seller text. Check location, condition and omissions.';
  return [header,...rows].join('\n\n');
}

// Navigate only from the document we just checked. A user navigation, a
// redirect, a replaced document or a closed review window ends the run.
function marketplaceSession(tab, documentId, log, signal) {
  let expected = tab.url, currentDoc = documentId, loading = false;
  function check() {
    if (signal.aborted) throw Error('Search stopped.');
  }
  async function script(func,args) {
    check();
    const [result] = await chrome.scripting.executeScript({
      target:{tabId:tab.id,documentIds:[currentDoc]},func,args
    });
    check();
    if (!result || result.documentId !== currentDoc) throw Error('Page changed.');
    return result.result;
  }
  async function navigate(url) {
    if (url !== nassauVehicles && !/^https:\/\/www\.facebook\.com\/marketplace\/item\/\d{1,24}\/$/.test(url)) throw Error('Invalid listing.');
    if (url === expected) return;
    const before = expected;
    expected = url;
    loading = true;
    if (!await script((from,to)=>{
      if (location.href !== from) return false;
      location.assign(to);
      return true;
    },[before,url])) throw Error('Navigation interrupted.');
    for (let n=0; n<80; n++) {
      await new Promise(resolve=>setTimeout(resolve,250));
      check();
      const state = await chrome.tabs.get(tab.id);
      if (state.windowId !== tab.windowId) throw Error('Tab moved.');
      if (state.url !== url || state.status !== 'complete') continue;
      const [result] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>location.href});
      check();
      if (result?.result !== url) throw Error('Unexpected redirect.');
      currentDoc = result.documentId;
      loading = false;
      return;
    }
    throw Error('Page did not load. Check the tab and try again.');
  }
  return {
    navigate, check, log, read:kind=>script(readMarketplace,[expected,kind]),
    accepts:change=>loading && (!change.url || change.url === expected),
    final:()=>({url:expected,documentId:currentDoc})
  };
}
