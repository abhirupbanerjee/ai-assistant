import { randomUUID } from 'node:crypto';
import type { Download, FileChooser, Page } from 'playwright';
import type { ViewerControl, ViewerDetails } from './types';
import { isAllowed, type DomainPolicy } from './egress';

const MAX_BYTES = 128 * 1024;
type Review = NonNullable<ViewerDetails['review']>;
type Decision = (control: ViewerControl, policy: string) => Promise<string | undefined>;

export function plainText(name: string, bytes: Buffer) {
  if (!/^[\w -]{1,80}\.txt$/i.test(name) || bytes.length > MAX_BYTES) throw Error('Unsupported file');
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw Error('Invalid text');
  return text;
}

export function allowedUrl(value: string, domains: DomainPolicy) {
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || !isAllowed(url,domains)) {
    throw Error('Navigation outside the allowed domains');
  }
  return url;
}

/** In-memory owner channel. Only opaque IDs and review summaries go to the viewer.
 * Approval callbacks and staged files never enter model observations or storage. */
export class Supervision {
  readonly tabs = new Map<string,Page>();
  paused = false;
  notice?: string;
  private pending?: { review:Review; page:Page; decide:Decision; discard:()=>void; timer:NodeJS.Timeout };
  constructor(private domains:DomainPolicy, private changed:()=>void) {}

  get review() { return this.pending?.review; }

  details(page:Page): ViewerDetails {
    const tabs = Array.from(this.tabs, ([id,p]) => ({id,origin:this.origin(p)}));
    return {tabs, activeTab:this.id(page), paused:this.paused, notice:this.notice, review:this.review};
  }

  id(page:Page) { return Array.from(this.tabs).find(([,p]) => p === page)?.[0] ?? ''; }

  origin(page:Page) {
    try { return allowedUrl(page.url(),this.domains).origin; } catch { return 'Unavailable'; }
  }

  clear() {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.discard();
    }
  }

  message(text:string) {
    this.notice = text;
    this.changed();
  }

  request(page:Page, type:Review['type'], label:string, decide:Decision, discard=()=>{}) {
    if (this.pending || this.paused || this.origin(page) === 'Unavailable') {
      discard();
      return false;
    }
    const id = randomUUID();
    const review = {id,type,label,origin:this.origin(page),expires:Date.now()+60000};
    const timer = setTimeout(() => {
      this.clear();
      this.message('Review expired. No action taken.');
    },60000);
    this.pending = {review,page,decide,discard,timer};
    this.notice = undefined;
    this.changed();
    return true;
  }

  async resolve(page:Page, control:ViewerControl, policy:string) {
    const item = this.pending;
    if (!item || !('id' in control) || control.id !== item.review.id || item.page !== page) throw Error('Review unavailable');
    const isDialog = item.review.type === 'dialog';
    if (isDialog !== (control.type === 'acceptDialog' || control.type === 'dismissDialog')) throw Error('Review mismatch');
    if (control.type === 'reject' || control.type === 'dismissDialog') {
      this.clear();
      this.message('Request declined.');
      return;
    }
    if (Date.now() >= item.review.expires || item.review.origin !== this.origin(page) ||
        control.type !== (isDialog ? 'acceptDialog' : item.review.type === 'step' ? 'approve' : item.review.type)) throw Error('Review mismatch');
    this.pending = undefined;
    clearTimeout(item.timer);
    try {
      const result = await item.decide(control,policy);
      this.message('Review completed. Check the page before continuing.');
      return result;
    } catch {
      this.message('Step unavailable or changed. Check the page before retrying.');
      throw Error('Review failed');
    } finally { item.discard(); }
  }

  async upload(page:Page, chooser:FileChooser) {
    if (await chooser.element().ownerFrame() !== page.mainFrame()) return;
    this.request(page,'upload','Attach one .txt file to this page. The site may send it immediately.',async c => {
      if (c.type !== 'upload') throw Error();
      const buffer = Buffer.from(c.text);
      plainText(c.name,buffer);
      await chooser.setFiles({name:c.name,mimeType:'text/plain',buffer},{timeout:4000});
      return undefined;
    });
  }

  async download(page:Page, download:Download) {
    const name = download.suggestedFilename();
    const discard = () => { void download.delete().catch(()=>{}); };
    try {
      if (allowedUrl(download.url(),this.domains).origin !== this.origin(page) ||
          !/^[\w -]{1,80}\.txt$/i.test(name)) throw Error();
      const stream = await download.createReadStream();
      const chunks:Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_BYTES) throw Error();
        chunks.push(chunk);
      }
      const text = plainText(name,Buffer.concat(chunks));
      return {label:name+' · '+size+' bytes to your device', text};
    } finally { discard(); }
  }
}
