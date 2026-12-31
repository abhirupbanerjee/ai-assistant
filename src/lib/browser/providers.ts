import { getBrowserWorkerClient, isBrowserWorkerConfigured } from './client';
import { ownedGrant, readDesktop, requestDesktopStep } from './desktop';
import { BrowserPolicyError } from './routing';
import { audit, policy } from './policy';
import type { BrowserMode, BrowserAction, BrowserCommandResult, BrowserSessionInfo } from '../../types/browser';
import type { BrowserAdapter } from './interface';

type Access = Awaited<ReturnType<typeof policy>>;

export function adapter(p: Access, session: BrowserSessionInfo): BrowserAdapter {
  const id = session.sessionId;
  if (session.provider === 'desktop') {
    const grant = session.grantId;
    if (!grant) throw new BrowserPolicyError('Missing shared tab.');
    return {
      capabilities: p.config.desktopScroll === true ? ['observe','scroll'] : ['observe'],
      async initialize() { return null; },
      async execute(action, images) {
        if (action.type === 'scroll' && p.config.desktopScroll === true && action.expectedRevision === grant) {
          await requestDesktopStep(p,grant,action.deltaY);
          return {success:true,state:'observing',checkpoint:null,
            message:'Scroll queued for the companion. Local settings control execution. The approved snapshot stays unchanged until shared again.'};
        }
        if (action.type !== 'observe') throw new BrowserPolicyError('Desktop only supports approved snapshots.');
        return { success: true, state: 'observing', checkpoint: null, ...await readDesktop(p, grant, images && p.images, id) };
      },
      async terminate() { await ownedGrant(p.userId, p.threadId, grant, true); },
      async stream() {
        const shared = await ownedGrant(p.userId, p.threadId, grant);
        return new Response('data: ' + JSON.stringify({ type: 'state', sessionId: id, state: 'observing',
          provider: 'desktop', url: shared.origin, checkpoint: null }) + '\n\n',
          { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
      },
    };
  }
  if (session.provider !== 'cloud' || !isBrowserWorkerConfigured()) throw new BrowserPolicyError('Cloud browser unavailable.');
  const worker = getBrowserWorkerClient();
  // Only an explicit administrator opt-in enables cloud interaction on legacy installations.
  const readOnly = p.config.readOnly !== false;
  return {
    capabilities: ['observe', 'navigate', ...(readOnly ? [] : ['click','fill','select','scroll','hover','wait','key','back','forward','reload','switchTab'] as const)],
    async initialize(ttl) { return (await worker.createSession(id,p.domains,ttl,p.config.fileTransfers === true,p.publicWeb)).workerSessionId; },
    async execute(action, images) {
      if (!this.capabilities.includes(action.type)) throw new BrowserPolicyError('Action disabled by policy.');
      if (action.type === 'navigate') p.origin(action.url);
      if (!['navigate','observe','scroll','wait','switchTab'].includes(action.type) && !session.task?.trim()) {
        throw new BrowserPolicyError('A supervised task is required.');
      }
      const result = await worker.executeAction(id,action,images && p.images,p.revision);
      if (result.observation?.url && result.observation.state !== 'takeover' && result.observation.url !== 'about:blank') {
        p.origin(result.observation.url);
      }
      return result;
    },
    terminate: () => worker.terminate(id),
    stream: signal => worker.stream(id,signal),
  };
}

export function validAction(action: unknown): action is BrowserAction {
  if (!action || typeof action !== 'object') return false;
  const a = action as Record<string, unknown>;
  if (a.expectedRevision !== undefined && typeof a.expectedRevision !== 'string') return false;
  const short = (v: unknown, limit = 512) => typeof v === 'string' && !!v.trim() && v.length <= limit;
  if (a.type !== 'observe' && a.type !== 'navigate' && !short(a.expectedRevision,64)) return false;
  switch (a.type) {
    case 'observe': return a.offset === undefined || (Number.isSafeInteger(a.offset) && Number(a.offset) >= 0);
    case 'navigate': return short(a.url,2048);
    case 'back': case 'forward': case 'reload': return true;
    case 'switchTab': return short(a.tabId,64);
    case 'scroll': return Number.isSafeInteger(a.deltaY) && !!a.deltaY && Math.abs(Number(a.deltaY)) <= 1600;
    case 'key': return a.key === 'Tab' || a.key === 'Shift+Tab';
    case 'wait': return a.text === undefined ? short(a.selector) : a.selector === undefined && short(a.text,200);
    case 'hover':
    case 'click': return short(a.selector);
    case 'fill': case 'select': return short(a.selector) && typeof a.value === 'string' && a.value.length <= 1000;
    default: return false;
  }
}

export async function command(userId: number, session: BrowserSessionInfo, action: unknown, images = false, mode?: BrowserMode, model?: string): Promise<BrowserCommandResult> {
  if (!validAction(action)) throw new BrowserPolicyError('Invalid browser action.');
  const start = Date.now();
  const p = await policy(userId,session.threadId,session.provider,true,session,model);
  if (mode === 'auto' && p.config.autoEnabled === false) throw new BrowserPolicyError('Select Desktop or Cloud explicitly.');
  const {provider, sessionId} = session;
  try {
    const result = await adapter(p,session).execute(action, images);
    await audit(p,provider,action.type,result.success ? 'ok' : 'paused',sessionId,result.observation?.url,start);
    return result;
  } catch (error) {
    await audit(p,provider,action.type,error instanceof BrowserPolicyError ? 'denied' : 'failed',sessionId,undefined,start);
    throw error;
  }
}
