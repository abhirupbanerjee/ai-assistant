import type { ViewerControl } from '../../types/browser';
import { BrowserPolicyError } from './routing';

/** Never pass an arbitrary chat action or extra fields to the owner channel. */
export function viewerControl(input: unknown, config:Record<string,unknown>, task:string|null):ViewerControl {
  const c = (input ?? {}) as Record<string,unknown>;
  const id = (v:unknown):v is string => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v);
  switch (c.type) {
    case 'pause': case 'unpause': case 'back': case 'forward': case 'reload':
      return {type:c.type};
    case 'switchTab': case 'closeTab':
      if (id(c.tabId)) return {type:c.type,tabId:c.tabId};
      break;
    case 'navigate': case 'newTab':
      if (typeof c.url === 'string' && c.url.length <= 2048) return {type:c.type,url:c.url};
      break;
    case 'approve':
      if (config.readOnly !== false || !task?.trim()) throw new BrowserPolicyError('A supervised task and interaction permission are required.');
      if (id(c.id)) return {type:'approve',id:c.id};
      break;
    case 'reject': case 'acceptDialog': case 'dismissDialog':
      if (id(c.id)) return {type:c.type,id:c.id};
      break;
    case 'upload': case 'download':
      if (config.fileTransfers !== true) throw new BrowserPolicyError('File transfers disabled.');
      if (!id(c.id)) break;
      if (c.type === 'download') return {type:'download',id:c.id};
      if (typeof c.name === 'string' && /^[\w -]{1,80}\.txt$/i.test(c.name) && typeof c.text === 'string' &&
          Buffer.byteLength(c.text) <= 131072 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(c.text)) {
        return {type:'upload',id:c.id,name:c.name,text:c.text};
      }
      break;
  }
  throw new BrowserPolicyError('Unsupported browser control or file.');
}
