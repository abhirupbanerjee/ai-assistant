/**
 * Playwright session manager for the browser worker.
 *
 * Owns a single dedicated Chromium instance (launched WITHOUT --no-sandbox so
 * the Chromium sandbox stays enabled) and one isolated, cookie-less
 * `BrowserContext` per session. Enforces the checkpoint state machine and never
 * emits sensitive `value` attributes in ARIA snapshots.
 */

import { acceptCommand } from './command';
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import { createEgressGuard, isAllowed } from './egress';
import { logger } from './logger';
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
  allowlist: string[];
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
  private sessions = new Map<string, Session>(); // keyed by app sessionId
  private ttlMs: number;

  constructor(ttlMs: number) {
    super();
    this.ttlMs = ttlMs;
  }

  async start(): Promise<void> {
    if (this.browser && this.browser.isConnected()) return;
    this.browser = await chromium.launch({
      headless: true,
      // Sandbox stays enabled. The container must provide a compatible seccomp
      // profile / user-namespace configuration (see Dockerfile note).
      args: ['--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
    });
    this.browser.on('disconnected', () => {
      this.browser = null;
    });
    logger.info('Chromium launched (sandbox enabled)');
  }

  async createSession(sessionId: string, allowlist: string[], ttlMs = this.ttlMs): Promise<SessionSnapshot> {
    await this.start();
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }
    if (!this.browser) throw new Error('Browser unavailable');

    const context = await this.browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
      serviceWorkers: 'block',
      // No storageState / no persistent context → no cookie persistence.
    });
    let page: Page;
    try {
      await context.route('**/*', createEgressGuard(allowlist));
      page = await context.newPage();
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }

    const workerSessionId = randomUUID();
    const session: Session = {
      appSessionId: sessionId,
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
      ttlTimer: this.scheduleTtl(sessionId, ttlMs),
      takeoverEpoch: 0,
    };
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) session.revision = undefined;
    });
    this.sessions.set(sessionId, session);

    logger.info('Session created', { sessionId, workerSessionId, allowlist });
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
    if (active) session.lastActivity = Date.now();
    return session;
  }

  hasSession(id: string): boolean { return this.sessions.has(id); }

  expiresAt(sessionId: string): string {
    const session = this.getSession(sessionId);
    return new Date(session.lastActivity + session.ttlMs).toISOString();
  }

  getSnapshot(sessionId: string): SessionSnapshot {
    const session = this.getSession(sessionId);
    return {
      workerSessionId: session.workerSessionId,
      state: session.state,
      checkpoint: session.checkpoint,
      url: session.lastUrl,
      title: session.lastTitle,
      takeoverEpoch: session.takeoverEpoch,
    };
  }

  /** Build a sanitized ARIA-like tree. `value` attributes are never read. */
  private async buildAria(page: Page, offset: number) {
    return page.evaluate(start => {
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
      return { text, tables, aria: out, nextOffset: end < nodes.length ? end : undefined };
    }, offset);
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
    if (session.state === 'takeover') {
      return {
        url: this.redactUrl(session.page.url()),
        title: '',
        state: session.state,
        checkpoint: session.checkpoint,
        aria: [],
        message: 'Session is in user takeover. Observation content is withheld from the agent.',
      };
    }

    const { aria, nextOffset, text, tables } = await this.buildAria(session.page, offset);
    let screenshotDataUrl: string | undefined;
    if (includeScreenshot) {
      const image = await session.page.screenshot({
        type: 'jpeg', quality: 65,
        mask: [session.page.locator('input, textarea, select, [contenteditable], [hidden], [aria-hidden="true" i], iframe')],
      });
      screenshotDataUrl = 'data:image/jpeg;base64,' + image.toString('base64');
    }

    session.revision = randomUUID();
    return {
      url: session.lastUrl.split(/[?#]/)[0],
      title: session.lastTitle,
      state: session.state,
      checkpoint: session.checkpoint,
      observedAt: new Date().toISOString(),
      revision: session.revision,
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

  async deliver(id: string, action: Action, includeScreenshot: boolean, delivery: unknown): Promise<CommandResult> {
    const session = this.getSession(id);
    if (!acceptCommand(delivery,id,session.revision,session.processed)) {
      return {success:false,state:session.state,checkpoint:session.checkpoint,message:'Stale or duplicate command. Observe the page again.'};
    }
    if (action.type !== 'observe') session.revision = undefined;
    return this.executeAction(id,action,includeScreenshot);
  }

  async executeAction(
    sessionId: string,
    action: Action,
    includeScreenshot = false
  ): Promise<CommandResult> {
    const session = this.getSession(sessionId, true);
    if (session.state === 'takeover' || session.state === 'final_confirm') {
      return { success: false, state: session.state, checkpoint: session.checkpoint,
        message: 'Waiting for the user to take control and return the session.' };
    }

    if (action.type === 'observe') {
      const offset = action.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid observation offset');
      return this.afterAction(session, includeScreenshot, offset);
    }
    if ((await this.detectSensitiveState(session.page)).state === 'takeover') {
      await this.takeover(sessionId);
      return { success: false, state: 'takeover', checkpoint: 'takeover', message: 'Private step requires takeover.' };
    }
    if (action.type !== 'navigate') {
      const locator = session.page.locator(action.selector);
      if (await locator.count() !== 1) {
        session.state = 'needs_form_input';
        session.checkpoint = 'needs_form_input';
        this.emit('state', sessionId);
        return { success: false, state: session.state, checkpoint: session.checkpoint,
          message: 'The selector must match exactly one element. Observe the page again.' };
      }
    }

    switch (action.type) {
      case 'navigate': {
        const url = new URL(action.url);
        if (!['http:', 'https:'].includes(url.protocol) || !isAllowed(url, session.allowlist)) {
          throw new Error('Navigation outside the allowed domains');
        }
        await session.page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        return this.afterAction(session, includeScreenshot);
      }
      case 'fill': {
        if (SENSITIVE_SELECTOR_RE.test(action.selector)) {
          return {
            success: false,
            state: session.state,
            checkpoint: session.checkpoint,
            message: 'Refusing to fill a sensitive field (password/OTP/card). This requires user takeover.',
          };
        }
        const locator = session.page.locator(action.selector);
        await locator.fill(action.value);
        return this.afterAction(session, includeScreenshot);
      }
      case 'select': {
        if (SENSITIVE_SELECTOR_RE.test(action.selector)) {
          return {
            success: false,
            state: session.state,
            checkpoint: session.checkpoint,
            message: 'Refusing to select a sensitive field. This requires user takeover.',
          };
        }
        const locator = session.page.locator(action.selector);
        await locator.selectOption(action.value);
        return this.afterAction(session, includeScreenshot);
      }
      case 'click': {
        // Inspect and click the same DOM node. Evaluate the pattern in Node,
        // since the page cannot access module-level constants.
        const target = await session.page.locator(action.selector).elementHandle();
        const label = await target.evaluate(el => {
          const control = el.closest('button, a, input, [role="button"]') ?? el;
          return [control.textContent, control.getAttribute('aria-label'), control.getAttribute('title'),
            control instanceof HTMLInputElement ? control.value : ''].join(' ');
        });
        if (IRREVERSIBLE_TEXT_RE.test(label.replace(/\s+/g, ' '))) {
          await target.dispose();
          session.state = 'final_confirm';
          session.checkpoint = 'final_confirm';
          this.emit('state', sessionId);
          return {
            success: false,
            state: session.state,
            checkpoint: session.checkpoint,
            message:
              'This action is irreversible and requires explicit user confirmation. Present a summary and have the user click the final action in the panel.',
          };
        }
        try { await target.click(); } finally { await target.dispose(); }
        return this.afterAction(session, includeScreenshot);
      }
      default:
        return { success: false, state: session.state, checkpoint: session.checkpoint, message: 'Unknown action type' };
    }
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
    // Handback: invalidate any in-flight/late input events immediately.
    session.takeoverEpoch += 1;

    await this.refreshMeta(session);
    const detected = await this.detectSensitiveState(session.page);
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
    clearTimeout(session.ttlTimer);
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
    for (const id of Array.from(this.sessions.keys())) {
      await this.terminate(id);
    }
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}
