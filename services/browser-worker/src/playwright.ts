/**
 * Playwright session manager for the browser worker.
 *
 * Owns a single dedicated Chromium instance (launched WITHOUT --no-sandbox so
 * the Chromium sandbox stays enabled) and one isolated, cookie-less
 * `BrowserContext` per session. Enforces the checkpoint state machine and never
 * emits sensitive `value` attributes in ARIA snapshots.
 */

import { binding, matches, profileGuard, restore, seal, type Binding } from './profile';
import { acceptCommand } from './command';
import { allowedUrl, Supervision } from './supervision';
import { chromium, Browser, BrowserContext, Page, type JSHandle } from 'playwright';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import { publicProxy } from './public-proxy';
import { createEgressGuard, type DomainPolicy } from './egress';
import { logger } from './logger';
import { browserFailure } from './readiness';
import type {
  Action,
  AriaNode,
  BrowserState,
  Checkpoint,
  CommandResult,
  InputEvent,
  InputResult,
  Observation,
  SessionSnapshot,
  ViewerControl,
} from './types';

interface Session {
  /** Key used by the app (browser_sessions.id) for routing commands/events. */
  appSessionId: string;
  /** Opaque handle the app stores as browser_sessions.worker_session_id. */
  workerSessionId: string;
  context: BrowserContext;
  page: Page;
  state: BrowserState;
  checkpoint: Checkpoint | null;
  allowlist: DomainPolicy;
  lastUrl: string;
  lastTitle: string;
  lastActivity: number;
  ttlTimer: NodeJS.Timeout;
  /**
   * Takeover generation. Incremented on every takeover()/resume() transition;
   * human input must carry the current epoch or it is rejected as stale.
   */
  takeoverEpoch: number;
  ttlMs: number;
  processed: Map<string, number>;
  revision?: string;
  navigation: number;
  ui: Supervision;
  controls?: JSHandle<Element[]>;
  selectors: string[];
  lastAttempt?: string;
  attempts: number;
  approvedOrigin?: string;
  transfers: boolean;
  profile?: Binding;
  profileTimer?: NodeJS.Timeout;
}

/** Selectors that the agent is NEVER allowed to fill (credential/payment data). */
const SENSITIVE_SELECTOR_RE =
  /password|passwd|pwd|otp|mfa|captcha|cvv|cc-number|card.?number|credit.?card|account.?number/i;

/** Text patterns that mark an irreversible action. */
const IRREVERSIBLE_TEXT_RE =
  /(book|pay now|confirm (booking|order|payment|reservation)|purchase|reserve|submit order|place order|finalize|complete booking)/i;

const SENSITIVE_URL_RE =
  /(login|signin|sign-in|auth|mfa|otp|captcha|verify|checkout|payment|billing|card|pay\b)/i;

export class BrowserSessionManager extends EventEmitter {
  private browser: Browser | null = null;
  private launching?: Promise<void>;
  private probing?: Promise<{ready:true} | {ready:false; reason:string}>;
  private sessions = new Map<string, Session>(); // keyed by app sessionId
  private ttlMs: number;

  constructor(ttlMs: number) {
    super();
    this.ttlMs = ttlMs;
  }

  async start(): Promise<void> {
    if (this.browser && this.browser.isConnected()) return;
    if (!this.launching) {
      this.launching = this.launch().finally(() => { this.launching = undefined; });
    }
    return this.launching;
  }

  private async launch(): Promise<void> {
    const browser = await chromium.launch({
      headless: true, chromiumSandbox:true,
      timeout: 15_000,
      // Keep worker credentials out of the browser child process.
      env: { HOME: process.env.HOME || '/tmp', TMPDIR: process.env.TMPDIR || '/tmp', PATH: process.env.PATH || '/usr/bin:/bin' },
      // Sandbox stays enabled. The container must provide a compatible seccomp
      // profile / user-namespace configuration (see Dockerfile note).
      args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
    }).catch(error => {
      logger.warn('Chromium launch failed', { reason: browserFailure(error) });
      throw error;
    });
    this.browser = browser;
    browser.on('disconnected', () => {
      if (this.browser === browser) this.browser = null;
    });
    logger.info('Chromium launched (sandbox enabled)');
  }

  // Admin-only check. No session record, URL, storage state or user data.
  checkReadiness() {
    if (!this.probing) {
      this.probing = this.probe().finally(() => { this.probing = undefined; });
    }
    return this.probing;
  }

  private async probe(): Promise<{ready:true} | {ready:false; reason:string}> {
    let context: BrowserContext | undefined;
    try {
      await this.start();
      if (!this.browser) return {ready:false, reason:'browser_closed'};
      context = await this.browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, offline: true });
      const page = await context.newPage();
      if (page.url() !== 'about:blank' || page.isClosed()) return {ready:false, reason:'browser_closed'};
      return {ready:true};
    } catch (error) {
      const reason = browserFailure(error);
      logger.warn('Blank page check failed', { reason });
      return {ready:false, reason};
    } finally {
      await context?.close().catch(() => undefined);
    }
  }

  async createSession(sessionId: string, allowlist: DomainPolicy, ttlMs = this.ttlMs, transfers = false) {
    return this.initialize(sessionId,allowlist,ttlMs,transfers);
  }

  isProfile(id:string) { return !!this.sessions.get(id)?.profile; }

  async openProfile(id:string, domains:string[], input:unknown, encrypted:unknown, ttlMs:number) {
    const profile=binding(input,domains);
    // Verify the authenticated envelope before creating a page or making a request.
    const cookies=encrypted===null ? [] : restore(encrypted,profile);
    await this.initialize(id,[new URL(profile.origin).hostname],ttlMs,false,profile,cookies);
    try {
      const s=this.getSession(id);
      await this.takeover(id);
      await s.page.goto(profile.origin,{waitUntil:'domcontentloaded',timeout:20000});
      if (!matches(s.page.url(),profile)) throw Error('Site unavailable');
      return {workerSessionId:s.workerSessionId};
    } catch (e) { await this.terminate(id); throw e; }
  }

  async remember(id:string,epoch:unknown) {
    const s=this.getSession(id);
    const profile=s.profile;
    if (!profile || s.state!=='takeover' || s.takeoverEpoch!==epoch || !matches(s.page.url(),profile))
      throw Error('Private takeover required');
    const navigation=s.navigation;
    const encrypted=await seal(s.context,profile);
    if (!this.hasSession(id) || s.takeoverEpoch!==epoch || s.navigation!==navigation ||
        !matches(s.page.url(),profile)) throw Error('Session changed');
    return {encrypted};
  }

  private async initialize(sessionId:string, allowlist:DomainPolicy, ttlMs:number, transfers:boolean,
    profile?:Binding, cookies?:ReturnType<typeof restore>):Promise<SessionSnapshot> {
    await this.start();
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }
    if (!this.browser) throw new Error('Browser unavailable');

    const tunnel = Array.isArray(allowlist) ? undefined : await publicProxy(allowlist);
    const context = await this.browser.newContext({
      ...(tunnel ? {proxy:tunnel.proxy} : {}),
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
      serviceWorkers: 'block',
      acceptDownloads: transfers,
      ...(profile && cookies ? {storageState:{cookies,origins:[]}} : {}),
    }).catch(error => { tunnel?.close(); throw error; });
    if (tunnel) context.once('close', () => tunnel.close());
    let page: Page;
    try {
      if (profile) {
        await context.route('**/*',profileGuard(profile));
        await context.routeWebSocket('**/*',ws=>ws.close());
      } else await context.route('**/*', createEgressGuard(allowlist));
      page = await context.newPage();
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }

    const workerSessionId = randomUUID();
    const session: Session = {
      appSessionId: sessionId, profile,
      workerSessionId,
      context,
      page,
      state: 'created',
      checkpoint: null,
      allowlist,
      lastUrl: 'about:blank',
      lastTitle: '',
      lastActivity: Date.now(),
      ttlMs,
      processed: new Map(),
      selectors: [], attempts:0, navigation:0, transfers,
      ui:new Supervision(allowlist, () => this.emit('state',sessionId)),
      ttlTimer: this.scheduleTtl(sessionId, ttlMs),
      takeoverEpoch: 0,
    };
    this.bindPage(session,page);
    context.on('page', popup => this.bindPage(session,popup));
    this.sessions.set(sessionId, session);
    if (profile) session.profileTimer=setTimeout(()=>{
      void this.terminate(sessionId,'expired');
    },Math.max(0,profile.until-Date.now()));

    logger.info('Session created', { hostCount: Array.isArray(allowlist) ? allowlist.length : undefined });
    return this.getSnapshot(sessionId);
  }

  private scheduleTtl(sessionId: string, delay: number): NodeJS.Timeout {
    return setTimeout(() => {
      const s = this.sessions.get(sessionId);
      if (!s) return;
      if (Date.now() - s.lastActivity >= s.ttlMs) {
        logger.info('Session expired by TTL', { sessionId });
        this.terminate(sessionId, 'expired').catch((err) =>
          logger.warn('TTL terminate failed', { err: String(err) })
        );
      } else {
        s.ttlTimer = this.scheduleTtl(sessionId, s.lastActivity + s.ttlMs - Date.now());
      }
    }, delay);
  }

  private getSession(sessionId: string, active = false): Session {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session: ${sessionId}`);
    if (session.profile && session.profile.until<=Date.now()) throw Error('Profile expired');
    if (active) session.lastActivity = Date.now();
    return session;
  }

  hasSession(id: string): boolean { return this.sessions.has(id); }

  expiresAt(sessionId: string): string {
    const session = this.getSession(sessionId);
    return new Date(Math.min(session.lastActivity+session.ttlMs,session.profile?.until ?? Infinity)).toISOString();
  }

  getSnapshot(sessionId: string): SessionSnapshot {
    const session = this.getSession(sessionId);
    return {
      workerSessionId: session.workerSessionId,
      viewer:session.ui.details(session.page),
      state: session.state,
      checkpoint: session.checkpoint,
      url: session.profile ? session.profile.origin : session.lastUrl,
      title: session.profile && session.state==='takeover' ? '' : session.lastTitle,
      takeoverEpoch: session.takeoverEpoch,
    };
  }

  /** Build a sanitized ARIA-like tree. `value` attributes are never read. */
  private async buildAria(session: Session, offset: number) {
    const handle = await session.page.evaluateHandle(start => {
      const out: AriaNode[] = [];
      const excluded = 'input, select, textarea, [contenteditable], [hidden], [aria-hidden="true" i], iframe, script, style, noscript';
      const visible = (el: Element) => !el.closest(excluded) && el.checkVisibility({visibilityProperty:true, opacityProperty:true});
      const read = (el: Element, limit: number) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let result = '';
        while (result.length < limit && walker.nextNode()) {
          const parent = walker.currentNode.parentElement;
          if (parent && visible(parent)) result += ' ' + walker.currentNode.textContent?.trim();
        }
        return result.trim().slice(0,limit);
      };

      // Controls may expose labels, never their text values or hidden descendants.
      const nodes = Array.from(document.querySelectorAll('a, button, input, select, textarea, [role]'))
        .filter(el => !el.closest('[hidden], [aria-hidden="true" i], [contenteditable], iframe') &&
          !el.parentElement?.closest('input, select, textarea') &&
          el.checkVisibility({visibilityProperty:true, opacityProperty:true}));

      const cssEscape = (s: string): string => {
        try {
          if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
            return CSS.escape(s);
          }
        } catch {
          /* fall through */
        }
        return s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
      };
      const attrEscape = (s: string): string =>
        s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

      const end = Math.min(start + 200, nodes.length);
      for (let i = start; i < end; i++) {
        const el = nodes[i];
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || tag;
        const name = (
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.getAttribute('placeholder') ||
          read(el, 120)
        )
          .trim()
          .slice(0, 120);

        let selector: string;
        if (el.id) selector = `#${cssEscape(el.id)}`;
        else if (el.getAttribute('data-testid')) selector = `[data-testid="${attrEscape(el.getAttribute('data-testid')!)}"]`;
        else if (el.getAttribute('name')) selector = `${tag}[name="${attrEscape(el.getAttribute('name')!)}"]`;
        else if (el.getAttribute('aria-label')) selector = `[aria-label="${attrEscape(el.getAttribute('aria-label')!)}"]`;
        else selector = tag;

        if (document.querySelectorAll(selector).length !== 1) {
          const path: string[] = [];
          for (let node: Element | null = el; node; node = node.parentElement) {
            const parent: Element | null = node.parentElement;
            path.unshift(parent ? ':nth-child(' + (Array.from(parent.children).indexOf(node) + 1) + ')' : ':root');
          }
          selector = path.join(' > ');
        }
        out.push({ role, name, selector });
      }
      const text = read(document.body,12000);
      const tables = Array.from(document.querySelectorAll('table')).filter(visible).slice(0,4).map(table =>
        Array.from(table.rows).filter(visible).slice(0,30).map(row =>
          Array.from(row.cells).slice(0,12).map(cell => read(cell,100))));
      return { data:{text, tables, aria: out, nextOffset: end < nodes.length ? end : undefined}, targets:nodes.slice(start,end) };
    }, offset);
    try {
      await session.controls?.dispose().catch(()=>{});
      session.controls = await handle.getProperty('targets');
      const data = await handle.evaluate(value => value.data);
      session.selectors = data.aria.map(item => item.selector);
      return data;
    } finally { await handle.dispose(); }
  }

  /** Detect login / MFA / CAPTCHA / payment → require user takeover. */
  private async detectSensitiveState(page: Page): Promise<{ state: BrowserState; checkpoint: Checkpoint | null }> {
    const url = page.url().toLowerCase();
    let title = '';
    try {
      title = (await page.title()).toLowerCase();
    } catch {
      /* ignore */
    }

    if (SENSITIVE_URL_RE.test(`${url} ${title}`)) {
      return { state: 'takeover', checkpoint: 'takeover' };
    }

    const passwordCount = await page.locator('input[type="password"], input[autocomplete="one-time-code"]').count().catch(() => 0);
    if (passwordCount > 0) return { state: 'takeover', checkpoint: 'takeover' };

    const cardCount = await page
      .locator('input[autocomplete="cc-number"], input[name*="card"], input[name*="cc"]')
      .count()
      .catch(() => 0);
    if (cardCount > 0) return { state: 'takeover', checkpoint: 'takeover' };

    return { state: 'observing', checkpoint: null };
  }

  private async refreshMeta(session: Session): Promise<void> {
    session.lastUrl = session.page.url();
    try {
      session.lastTitle = await session.page.title();
    } catch {
      session.lastTitle = '';
    }
  }

  async observe(sessionId: string, includeScreenshot: boolean, offset = 0): Promise<Observation> {
    const session = this.getSession(sessionId);
    await this.refreshMeta(session);

    const detected = await this.detectSensitiveState(session.page);
    if (session.page.url() !== 'about:blank' && session.ui.origin(session.page) === 'Unavailable') detected.state = 'takeover';
    if (detected.state === 'takeover') {
      if (session.state !== 'takeover') session.takeoverEpoch++;
      session.state = 'takeover';
      session.checkpoint = 'takeover';
    } else if (session.state === 'created' || session.state === 'needs_form_input') {
      session.state = 'observing';
      session.checkpoint = null;
    }

    this.emit('state', sessionId);
    // Privacy: during takeover the agent gets checkpoint status only — no page
    // text, no ARIA tree, no screenshots, no full URL/title. Live frames stay
    // available exclusively to the authorized human viewer via the SSE stream.
    if (session.state === 'takeover' || session.state === 'final_confirm' || session.ui.paused || session.ui.review) {
      return {
        url: this.redactUrl(session.page.url()),
        title: '',
        state: session.state,
        checkpoint: session.checkpoint,
        aria: [],
        message: 'Session is in user takeover. Observation content is withheld from the agent.',
      };
    }

    const navigation = session.navigation;
    const epoch = session.takeoverEpoch;
    const { aria, nextOffset, text, tables } = await this.buildAria(session, offset);
    let screenshotDataUrl: string | undefined;
    if (includeScreenshot) {
      const image = await session.page.screenshot({
        type: 'jpeg', quality: 65,
        mask: [session.page.locator('input, textarea, select, [contenteditable], [hidden], [aria-hidden="true" i], iframe')],
      });
      screenshotDataUrl = 'data:image/jpeg;base64,' + image.toString('base64');
    }

    const privatePage = (await this.detectSensitiveState(session.page)).state === 'takeover';
    if (privatePage || navigation !== session.navigation || epoch !== session.takeoverEpoch ||
        session.lastUrl !== session.page.url()) {
      await this.takeover(sessionId);
      return {url:'',title:'',state:'takeover',checkpoint:'takeover',aria:[]};
    }
    session.revision = randomUUID();
    return {
      url: session.lastUrl.split(/[?#]/)[0],
      title: session.lastTitle,
      state: session.state,
      checkpoint: session.checkpoint,
      observedAt: new Date().toISOString(),
      revision: session.revision,
      tabId: session.ui.id(session.page),
      otherTabIds: Array.from(session.ui.tabs.keys()).filter(id=>id!==session.ui.id(session.page)),
      text, tables,
      aria,
      nextOffset,
      screenshotDataUrl,
    };
  }

  /** Redact a URL to its hostname for agent-facing status during takeover. */
  private redactUrl(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return '(unreachable url)';
    }
  }

  private async captureFrame(session: Session): Promise<string> {
    const buf = await session.page.screenshot({ type: 'jpeg', quality: 65 });
    const dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
    return dataUrl;
  }

  async getFrame(sessionId: string): Promise<string> {
    const session = this.getSession(sessionId);
    return this.captureFrame(session);
  }

  private bindPage(s:Session, page:Page) {
    const ui = s.ui;
    if (ui.tabs.size >= 6) { void page.close().catch(()=>{}); return; }
    const id = randomUUID();
    ui.tabs.set(id,page);
    const changed = () => this.emit('state',s.appSessionId);
    page.on('framenavigated',frame => {
      if (frame !== page.mainFrame()) return;
      if (page === s.page) {
        s.navigation++;
        s.revision = undefined;
        ui.clear();
        s.lastUrl = page.url();
        s.lastTitle = '';
        if (s.approvedOrigin && s.approvedOrigin !== ui.origin(page)) {
          s.state = 'takeover';
          s.checkpoint = 'takeover';
          s.takeoverEpoch++;
        }
      }
      changed();
    });
    page.on('close',() => {
      ui.tabs.delete(id);
      if (!this.sessions.has(s.appSessionId)) return;
      if (page === s.page) {
        const next = ui.tabs.values().next().value;
        if (!next) { void this.terminate(s.appSessionId); return; }
        this.activate(s,next);
      }
      changed();
    });
    page.on('dialog',dialog => {
      const dismiss = () => { void dialog.dismiss().catch(()=>{}); };
      if (page !== s.page || s.state !== 'takeover' || dialog.type() !== 'confirm' ||
          !dialog.message().trim() || dialog.message().length > 500) {
        dismiss();
        ui.message('Page dialog dismissed. Review the page before continuing.');
        return;
      }
      let accepted = false;
      ui.request(page,'dialog',dialog.message(),async () => {
        await dialog.accept();
        accepted = true;
        return undefined;
      },()=>{ if (!accepted) dismiss(); });
    });
    page.on('filechooser',chooser => {
      if (s.transfers && page === s.page && s.state === 'takeover') {
        void ui.upload(page,chooser).catch(()=>ui.message('File unavailable.'));
      } else ui.message('Upload blocked. File transfers require permission and takeover.');
    });
    page.on('download',async download => {
      if (!s.transfers || page !== s.page || s.state !== 'takeover') {
        await download.cancel().catch(()=>{});
        await download.delete().catch(()=>{});
        ui.message('Download blocked. File transfers require permission and takeover.');
        return;
      }
      const epoch = s.takeoverEpoch;
      const navigation = s.navigation;
      try {
        const file = await ui.download(page,download);
        if (epoch === s.takeoverEpoch && page === s.page && navigation === s.navigation && this.hasSession(s.appSessionId)) {
          ui.request(page,'download',file.label,async () => file.text);
        }
      } catch { ui.message('Download discarded. Only same-site UTF-8 .txt files up to 128 KiB are supported.'); }
    });
    if (s.page !== page) ui.message('New tab available. Select it to review before sharing.');
  }

  private activate(s:Session, page:Page) {
    s.ui.clear();
    s.page = page;
    s.navigation++;
    s.revision = undefined;
    s.approvedOrigin = undefined;
    s.lastUrl = page.url();
    s.lastTitle = '';
    s.state = 'takeover';
    s.checkpoint = 'takeover';
    s.takeoverEpoch++;
    s.ui.paused = false;
    s.attempts = 0;
    s.lastAttempt = undefined;
    this.emit('state',s.appSessionId);
  }

  // Modal dialogs block the Playwright operation that opened them. Only the
  // matching owner decision may bypass the session queue to release that operation.
  async answerDialog(id:string,control:ViewerControl,policy:string) {
    const s = this.getSession(id);
    if (s.ui.review?.type !== 'dialog' || s.state !== 'takeover') throw Error('No active confirmation');
    await s.ui.resolve(s.page,control,policy);
    return {...this.getSnapshot(id),expiresAt:this.expiresAt(id)};
  }

  async control(id:string, control:ViewerControl, policy:string) {
    const s = this.getSession(id,true);
    const {ui,page} = s;
    let file: string | undefined;
    if ('id' in control) {
      if ((control.type === 'upload' || control.type === 'download') && (!s.transfers || s.state !== 'takeover')) throw Error('Transfer unavailable');
      file = await ui.resolve(page,control,policy);
      if (s.state === 'needs_form_input') {
        s.state = 'observing';
        s.checkpoint = null;
      }
      if (control.type === 'reject') ui.paused = s.state !== 'takeover';
    } else if (control.type === 'pause' || control.type === 'unpause') {
      if (s.state === 'takeover' || s.state === 'final_confirm') throw Error('Already suspended');
      ui.clear();
      ui.paused = control.type === 'pause';
      s.revision = undefined;
      s.state = 'observing';
      s.checkpoint = null;
      ui.message(ui.paused ? 'Automation paused.' : 'Ready for a fresh observation.');
    } else if ('tabId' in control) {
      const tab = ui.tabs.get(control.tabId);
      if (!tab) throw Error('Tab unavailable');
      if (control.type === 'closeTab') {
        if (ui.tabs.size < 2) throw Error('End the session to close its last tab');
        await tab.close();
      } else {
        this.activate(s,tab);
        await tab.bringToFront();
      }
    } else {
      if (s.state === 'final_confirm') throw Error('Take over first');
      if ('url' in control) allowedUrl(control.url,s.allowlist);
      if (control.type === 'newTab' && ui.tabs.size >= 6) throw Error('Tab limit reached');
      const target = control.type === 'newTab' ? await s.context.newPage() : page;
      this.activate(s,target);
      const options = {waitUntil:'domcontentloaded' as const,timeout:15000};
      if ('url' in control) await target.goto(control.url,options);
      else if (control.type === 'back') await target.goBack(options);
      else if (control.type === 'forward') await target.goForward(options);
      else if (control.type === 'reload') await target.reload(options);
    }
    await this.refreshMeta(s);
    this.emit('state',id);
    return {...this.getSnapshot(id),file};
  }

  async deliver(id:string, action:Action, includeScreenshot:boolean, delivery:unknown, policy = ''): Promise<CommandResult> {
    const s = this.getSession(id);
    const expected = (delivery as {expectedRevision?:string} | null)?.expectedRevision;
    if (!acceptCommand(delivery,id,s.revision,s.processed) || expected !== action.expectedRevision ||
        (action.type !== 'observe' && !(action.type === 'navigate' && s.state === 'created') && !expected)) {
      return this.blocked(s,'Stale or duplicate command. Observe again.');
    }
    return this.executeAction(id,action,includeScreenshot,policy);
  }

  private blocked(s:Session,message:string):CommandResult {
    return {success:false,state:s.state,checkpoint:s.checkpoint,message};
  }

  async executeAction(id:string, action:Action, includeScreenshot=false, policy=''): Promise<CommandResult> {
    const s = this.getSession(id,true);
    const {page,ui} = s;
    if (s.state === 'takeover' || s.state === 'final_confirm' || ui.paused || ui.review) {
      return this.blocked(s,'Waiting for the user in the browser panel. Stop and ask for review.');
    }
    if (action.type === 'observe') {
      const offset = action.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid offset');
      return this.afterAction(s,includeScreenshot,offset);
    }
    if ((await this.detectSensitiveState(page)).state === 'takeover') {
      await this.takeover(id);
      return this.blocked(s,'Private step requires takeover.');
    }
    const revision = s.revision;
    if (action.expectedRevision && action.expectedRevision !== revision) return this.blocked(s,'Page changed. Observe again.');
    s.revision = undefined;
    if (action.type === 'navigate') {
      const url = allowedUrl(action.url,s.allowlist);
      if (s.approvedOrigin && s.approvedOrigin !== url.origin) {
        return this.blocked(s,'Ask the owner to open the new site in the viewer.');
      }
      s.approvedOrigin = url.origin;
      await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:30000});
      return this.afterAction(s,includeScreenshot);
    }
    const navigation = s.navigation;
    const index = 'selector' in action && action.selector ? s.selectors.indexOf(action.selector) : -1;
    const attempt = [page.url(),action.type,index,'deltaY' in action ? action.deltaY : ''].join('|');
    s.attempts = s.lastAttempt === attempt ? s.attempts+1 : 1;
    s.lastAttempt = attempt;
    if (s.attempts > 3 && !['scroll','key'].includes(action.type)) {
      await this.takeover(id);
      return this.blocked(s,'Repeated step. Review the page before continuing.');
    }
    if (action.type === 'scroll') {
      if (!Number.isSafeInteger(action.deltaY) || !action.deltaY || Math.abs(action.deltaY)>1600) throw Error('Invalid scroll');
      const moved = await page.evaluate(y => {
        const before = scrollY;
        window.scrollBy({top:y,behavior:'instant'});
        return before !== scrollY;
      },action.deltaY);
      if (!moved) return this.blocked(s,'Scroll boundary reached. Observe again.');
      return this.afterAction(s,includeScreenshot);
    }
    if (action.type === 'wait') {
      const target = action.text ? page.getByText(action.text).first() :
        index >= 0 ? page.locator('css='+s.selectors[index]) : null;
      if (!target || !await target.waitFor({state:'visible',timeout:5000}).then(()=>true,()=>false)) {
        return this.blocked(s,'Expected text or control did not appear. Observe again.');
      }
      return this.afterAction(s,includeScreenshot);
    }
    if (action.type === 'switchTab') {
      const tabs = Array.from(ui.tabs.keys());
      const index = tabs.indexOf(action.tabId);
      if (index < 0 || ui.tabs.get(action.tabId) === page) return this.blocked(s,'Choose another tab from otherTabIds.');
      ui.message('The assistant requested tab '+(index+1)+'. Select it to review before sharing.');
      return this.blocked(s,'The owner must select the tab and return control.');
    }
    const needsUser = (message:string,final=false) => {
      s.state = final ? 'final_confirm' : 'needs_form_input';
      s.checkpoint = s.state;
      this.emit('state',id);
      return this.blocked(s,message);
    };
    const target = index >= 0 && s.controls
      ? (await s.controls.evaluateHandle((nodes,i) => nodes[i],index)).asElement() : null;
    if ('selector' in action && !target) return needsUser('Choose an observed control. Observe again.');
    const describe = async () => target?.evaluate(el => {
      const field = el as HTMLInputElement;
      const form = field.form;
      return {
        visible:el.isConnected && el.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
          !el.closest('[hidden],[aria-hidden=true i],[contenteditable]'),
        tag:el.tagName, kind:field.type, destination:(el as HTMLAnchorElement).href || form?.action || '',
        label:[el.getAttribute('aria-label'),el.getAttribute('title'),field.placeholder,
          el.matches('button,a') ? el.textContent : '',field.labels?.[0]?.innerText].join(' ').trim().slice(0,300),
        metadata:[el.id,field.name,el instanceof HTMLButtonElement && !form ? '' : field.type,field.autocomplete].join(' '),
        submit:!!form && ['submit','image','reset'].includes(field.type),
        download:el.hasAttribute('download'),
      };
    });
    const info = await describe();
    const dispose = () => { void target?.dispose().catch(()=>{}); };
    if (info) {
      const risky = info.submit || info.download || IRREVERSIBLE_TEXT_RE.test(info.label+' '+info.destination) ||
        /\b(send|submit|pay|order|save|publish|delete|remove|accept|authorize|allow|grant|confirm|sign|register|subscribe|upload|download|transfer|buy|post|share|approve|cancel|agree|apply|finish)\b/i.test(info.label+' '+info.metadata+' '+info.destination);
      if (!info.visible || SENSITIVE_SELECTOR_RE.test(info.label+' '+info.metadata) ||
          /one-time|cc-|webauthn|file|hidden|password|payment|passcode|security code|secret|token/i.test(info.metadata+' '+info.label) ||
          (info.destination && new URL(info.destination).origin !== ui.origin(page)) ||
          (action.type === 'fill' && (!['INPUT','TEXTAREA'].includes(info.tag) || !['text','search','textarea'].includes(info.kind))) ||
          (action.type === 'select' && info.tag !== 'SELECT')) {
        dispose();
        await this.takeover(id);
        return this.blocked(s,'Private or unsupported control. Complete it yourself.');
      }
      if (action.type === 'click' && (risky || !['A','BUTTON'].includes(info.tag) ||
          !/\b(next|previous|continue|back|more|details|expand|show|view|search|filter|open)\b/i.test(info.label))) {
        dispose();
        return needsUser('Take over and perform this action directly.',true);
      }
    }
    if (!policy || !revision || !s.approvedOrigin || s.approvedOrigin !== ui.origin(page)) {
      dispose();
      return needsUser('A fresh supervised session is required.');
    }
    const label = action.type+' '+(info?.label || ('key' in action ? action.key : ''))+
      ('value' in action ? ' → '+action.value : '');
    const queued = ui.request(page,'step',label,async (_,currentPolicy) => {
      if (currentPolicy !== policy || s.page !== page || navigation !== s.navigation || s.state !== 'needs_form_input' ||
          (await this.detectSensitiveState(page)).state === 'takeover' ||
          JSON.stringify(await describe()) !== JSON.stringify(info) || navigation !== s.navigation) throw Error('Stale step');
      const opts = {timeout:4000};
      switch (action.type) {
        case 'click': await target!.click(opts); break;
        case 'fill':
          await target!.fill(action.value,opts);
          if (await target!.inputValue(opts) !== action.value) throw Error('Field update unverified');
          break;
        case 'select':
          await target!.selectOption(action.value,opts);
          if (await target!.inputValue(opts) !== action.value) throw Error('Selection unverified');
          break;
        case 'hover': await target!.hover(opts); break;
        case 'key':
          if (action.key !== 'Tab' && action.key !== 'Shift+Tab') throw Error('Unsupported key');
          await page.keyboard.press(action.key); break;
        case 'back': await page.goBack(opts); break;
        case 'forward': await page.goForward(opts); break;
        case 'reload': await page.reload(opts); break;
        default: throw Error('Unknown action');
      }
      return undefined;
    },dispose);
    return needsUser(queued ? 'Review the proposed step in the browser panel. Stop until the user responds.' : 'Take over to continue.');
  }

  private async afterAction(session: Session, includeScreenshot: boolean, offset = 0): Promise<CommandResult> {
    await session.page.waitForLoadState('domcontentloaded', { timeout: 15000 });
    // Give client-rendered controls a bounded chance to settle.
    await session.page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => undefined);
    session.lastActivity = Date.now();
    const observation = await this.observe(session.appSessionId, includeScreenshot, offset);
    return { success: true, state: observation.state, checkpoint: observation.checkpoint, observation };
  }

  async takeover(sessionId: string): Promise<SessionSnapshot> {
    const session = this.getSession(sessionId, true);
    session.ui.clear();
    session.ui.paused = false;
    session.state = 'takeover';
    session.revision = undefined;
    session.checkpoint = 'takeover';
    // A new takeover period: stale input from any previous period is invalid.
    session.takeoverEpoch += 1;
    this.emit('state', sessionId);
    return this.getSnapshot(sessionId);
  }

  /**
   * Return control to the agent. Stops accepting human input first, discards
   * pending events and private frames, then rechecks the page: if it is still
   * a sensitive sign-in screen, takeover stays active; otherwise resume with a
   * fresh observation cycle (the next observe() call builds full content).
   */
  async resume(sessionId: string): Promise<SessionSnapshot> {
    const session = this.getSession(sessionId, true);
    if (session.state !== 'takeover') throw new Error('Take over before returning control');
    session.ui.clear();
    if (session.profile && !matches(session.page.url(),session.profile)) throw Error('Return to the approved site');
    session.approvedOrigin = session.ui.origin(session.page);
    // Handback: invalidate any in-flight/late input events immediately.
    session.takeoverEpoch += 1;

    await this.refreshMeta(session);
    const detected = await this.detectSensitiveState(session.page);
    if (session.page.url() !== 'about:blank' && session.ui.origin(session.page) === 'Unavailable') detected.state = 'takeover';
    if (detected.state === 'takeover') {
      // Still a sensitive sign-in screen — keep takeover active.
      session.state = 'takeover';
      session.checkpoint = 'takeover';
      session.takeoverEpoch += 1; // fresh period for the continued takeover
      this.emit('state', sessionId);
      return this.getSnapshot(sessionId);
    }

    session.state = 'observing';
    session.checkpoint = null;
    this.emit('state', sessionId);
    return this.getSnapshot(sessionId);
  }

  /**
   * Apply ordered human input events during takeover. Every event is checked
   * against the current takeover epoch at dispatch time; late events after
   * handback are rejected. Input payloads are never logged.
   */
  async applyHumanInput(sessionId: string, events: InputEvent[], epoch: number): Promise<InputResult> {
    const session = this.getSession(sessionId);

    if (session.state !== 'takeover') {
      return {
        success: false,
        accepted: 0,
        epoch: session.takeoverEpoch,
        state: session.state,
        checkpoint: session.checkpoint,
        message: 'Session is not in user takeover. Input events are not accepted.',
      };
    }
    if (epoch !== session.takeoverEpoch) {
      return {
        success: false,
        accepted: 0,
        epoch: session.takeoverEpoch,
        state: session.state,
        checkpoint: session.checkpoint,
        message: 'Input was captured in a previous takeover period and was discarded.',
      };
    }

    let accepted = 0;
    for (const event of events) {
      if (session.state !== 'takeover' || epoch !== session.takeoverEpoch) break;
      try {
        await this.applyInputEvent(session, event);
        accepted += 1;
      } catch {
        // Log the event type and failure only — never the payload.
        logger.warn('Human input event failed', {
          sessionId,
          eventType: event.type,
        });
        break;
      }
    }

    session.lastActivity = Date.now();
    await this.refreshMeta(session);
    return {
      success: accepted === events.length,
      accepted,
      epoch: session.takeoverEpoch,
      state: session.state,
      checkpoint: session.checkpoint,
      message: `${accepted} input event(s) applied.`,
    };
  }

  private async applyInputEvent(session: Session, event: InputEvent): Promise<void> {
    const page = session.page;
    switch (event.type) {
      case 'click': {
        if (!Number.isFinite(event.x) || !Number.isFinite(event.y)) return;
        await page.mouse.click(event.x, event.y);
        return;
      }
      case 'scroll': {
        await page.mouse.move(event.x, event.y);
        await page.mouse.wheel(event.deltaX, event.deltaY);
        return;
      }
      case 'type': {
        await page.keyboard.type(event.text, { delay: 10 });
        return;
      }
      case 'paste': {
        // Insert explicitly-pasted content in one shot (no clipboard access).
        await page.keyboard.insertText(event.text);
        return;
      }
      case 'key': {
        if (event.key === 'Shift+Tab') {
          await page.keyboard.press('Shift+Tab');
        } else {
          await page.keyboard.press(event.key);
        }
        return;
      }
      default: {
        const exhaustive: never = event;
        throw new Error(`Unsupported input event: ${JSON.stringify((exhaustive as { type: string }).type)}`);
      }
    }
  }

  async terminate(sessionId: string, state: 'terminated' | 'expired' = 'terminated'): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.ui.clear();
    clearTimeout(session.ttlTimer);
    clearTimeout(session.profileTimer);
    this.sessions.delete(sessionId);
    this.emit('ended', sessionId, state);
    try {
      await session.context.close();
    } catch (err) {
      logger.warn('Context close failed', { sessionId, err: String(err) });
    }
    logger.info('Session terminated', { sessionId });
  }

  async stop(): Promise<void> {
    await this.launching?.catch(() => undefined);
    for (const id of Array.from(this.sessions.keys())) {
      await this.terminate(id);
    }
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}
