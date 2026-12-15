// Opaque origin, no same-origin permission. Only this reviewer script is
// executable. Site markup arrives as data after the document has loaded.
export function reviewDocument(nonce: string) {
  if (!/^[a-f0-9-]{36}$/.test(nonce)) throw new Error('Invalid frame nonce');
  return `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>body{margin:8px}</style></head><body>
<script nonce="${nonce}">
window.addEventListener('message', function render(event) {
  if (event.source !== parent || event.data?.channel !== 'site-layout') return;
  window.removeEventListener('message', render);
  const { snapshot, interactive } = event.data;
  const { html, path, assets, styles } = snapshot;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const local = (url, from) => {
    try {
      const resolved = new URL(url, 'https://layout.invalid/' + from);
      return resolved.origin === 'https://layout.invalid' ? resolved.pathname.slice(1) : '';
    } catch { return ''; }
  };
  const css = (value, from) => value.replace(/url\\(\\s*['"]?([^'")]+)['"]?\\s*\\)/gi,
    (_, url) => 'url("' + (assets[local(url, from)] || '') + '")');
  parsed.querySelectorAll('script,base,meta,iframe,frame,object,embed,template,svg,math,noscript,audio,video,source').forEach(n => n.remove());
  for (const node of parsed.querySelectorAll('*')) {
    if (node.localName === 'link') {
      const sheet = local(node.getAttribute('href'), path);
      if (node.rel === 'stylesheet' && Object.hasOwn(styles, sheet)) {
        const style = document.createElement('style');
        style.textContent = css(styles[sheet], sheet);
        node.replaceWith(style);
      } else node.remove();
      continue;
    }
    if (node.localName === 'style') node.textContent = css(node.textContent, path);
    const src = node.getAttribute('src');
    for (const attr of [...node.attributes]) {
      if (/^(on|href|src|action|formaction|nonce|autofocus|ping|target|download|contenteditable|tabindex|background|is$)/i.test(attr.name)) node.removeAttribute(attr.name);
      if (attr.name === 'style') node.setAttribute('style', css(attr.value, path));
    }
    if (node.localName === 'img' && src && Object.hasOwn(assets, local(src, path))) node.src = assets[local(src, path)];
  }
  for (const node of [parsed.documentElement, parsed.body]) {
    const dest = node === parsed.body ? document.body : document.documentElement;
    for (const key of ['class','id','style','dir','lang']) if (node.hasAttribute(key)) dest.setAttribute(key, node.getAttribute(key));
  }
  document.head.append(...parsed.head.querySelectorAll('style'));
  document.body.replaceChildren(...parsed.body.childNodes);
  if (event.data.measure === true) {
    const measure = () => {
      const overflow = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
      parent.postMessage({channel:'site-width',overflow}, '*');
    };
    requestAnimationFrame(measure);
    document.fonts.ready.then(measure);
    Promise.allSettled(Array.from(document.images, img => img.decode())).then(measure);
  }
  document.addEventListener('submit', e => e.preventDefault(), true);
  document.addEventListener('keydown', e => {
    if (!['Tab','PageUp','PageDown','ArrowDown','ArrowUp','Home','End'].includes(e.key)) e.preventDefault();
  }, true);
  const highlight = document.createElement('style');
  document.head.append(highlight);
  function selector(node) {
    const parts = [];
    while (node && node !== document.body && node !== document.documentElement) {
      let index = 1;
      for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) if (prev.localName === node.localName) index++;
      if (!/^[a-z][a-z0-9-]*$/.test(node.localName)) return 'body';
      parts.unshift(node.localName + ':nth-of-type(' + index + ')');
      node = node.parentElement;
    }
    const result = ['body', ...parts].join(' > ');
    return result.length <= 700 ? result : 'body';
  }
  document.addEventListener('click', e => {
    e.preventDefault();
    if (!interactive) return;
    const region = selector(e.target);
    highlight.textContent = region + '{outline:3px solid #2563eb!important;outline-offset:-3px!important}';
    parent.postMessage({channel:'site-region',region}, '*');
  }, true);
  if (interactive) {
    const hover = document.createElement('style');
    hover.textContent = 'body *{cursor:crosshair!important}body *:hover:not(:has(:hover)){outline:2px dashed #2563eb;outline-offset:-2px}';
    document.head.append(hover);
  }
});
</script></body></html>`;
}
