/**
 * Browser Automation Tools — browser_task_start / browser_task_continue.
 *
 * These tools read approved desktop snapshots or drive the cloud worker through the
 * transport interface in `src/lib/browser/`. They are admin/category-gated via
 * tool_configs and disabled by default. Sensitive data (passwords, OTPs,
 * CAPTCHAs, payment details) never passes through these tools — the worker
 * refuses those fields and the checkpoint machine hands control to the user.
 */

import { browserHosts, champBlocks } from '../browser/settings';
import { recordEvidence } from '../browser/evidence';
import { adapter, command, validAction } from '../browser/providers';
import { audit, policy } from '../browser/policy';
import { BrowserPolicyError, routeBrowser } from '../browser/routing';
import { getRequestContext } from '../request-context';
import {
  createBrowserSession,
  terminateBrowserSession,
  expireStaleBrowserSessions,
  getBrowserSessionForUser,
  getUserByEmail,
  updateBrowserSession,
} from '../db/compat';
import type { ToolDefinition, ValidationResult, ToolExecutionOptions } from '../tools';
import type { BrowserMode, BrowserCommandResult } from '@/types/browser';

const DEFAULT_TTL_MS = 15 * 60 * 1000;

function fail(errorCode: string, error: string): string {
  return JSON.stringify({ success: false, error, errorCode });
}

async function resolveDbUserId(): Promise<number> {
  const ctx = getRequestContext();
  if (!ctx.userId) throw new Error('No authenticated user context available');
  const dbUser = await getUserByEmail(ctx.userId);
  if (!dbUser) throw new Error('Authenticated user not found in database');
  return dbUser.id;
}

export { coerceAllowlist, BrowserPolicyError } from '../browser/routing';

function timeoutMs(minutes: unknown): number {
  if (minutes === undefined) return DEFAULT_TTL_MS;
  const ms = typeof minutes === 'number' ? minutes * 60000 : NaN;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647) throw new Error('Invalid session timeout');
  return ms;
}

export async function startBrowserSession(userId: number, threadId: string | null, task: string | null, startUrl?: string,
  mode: BrowserMode = 'auto', grantId?: string, message = '', model?: string) {
  const started = Date.now();
  const provider = routeBrowser(mode, Boolean(grantId), message, startUrl);
  const p = await policy(userId,threadId,provider,false,undefined,model);
  if (mode === 'auto' && p.config.autoEnabled === false) throw new BrowserPolicyError('Select Desktop or Cloud explicitly.');
  const ttlMs = timeoutMs(p.config.sessionTtlMinutes);
  const desktop = provider === 'desktop';
  if (desktop && startUrl) throw new BrowserPolicyError('Desktop reads the shared snapshot only. Omit startUrl.');
  if (startUrl && !desktop) {
    try { p.origin(startUrl); }
    catch (error) {
      // Only an ordinary denied origin belongs in the ledger. Never persist
      // userinfo, paths, query strings or malformed input.
      const denied = error instanceof BrowserPolicyError && error.message === 'Website not permitted.';
      await audit(p,provider,'start','denied',undefined,denied ? new URL(startUrl).origin : undefined,started);
      throw error;
    }
  }
  await expireStaleBrowserSessions();
  const record = await createBrowserSession({
    policyRevision: p.revision, userId, threadId, task: desktop ? null : task, allowlist: p.domains, publicWeb:p.publicWeb, expiresInMs: ttlMs,
    organizationId: p.organizationId, provider, grantId: desktop ? grantId : null,
    routeReason: desktop ? 'User-shared tab' : mode === 'cloud' ? 'Cloud selected' : 'Independent website task',
  }).catch(async error => {
    if (error instanceof BrowserPolicyError) await audit(p,provider,'start','denied');
    throw error;
  });
  const { sessionId } = record;
  let client: ReturnType<typeof adapter> | undefined;
  try {
    client = adapter(p, record);
    const workerSessionId = await client.initialize(ttlMs);
    const result = await client.execute(startUrl && !desktop ? {type:'navigate',url:startUrl} : {type:'observe'}, true);
    if (!result.success || !result.observation) throw new Error('Browser startup failed.');
    const observation = result.observation;
    const session = await updateBrowserSession(sessionId, {
      workerSessionId, expiresAt: result.expiresAt, state: observation.state, currentUrl: observation.url,
      pageTitle: desktop ? null : observation.title, pendingCheckpoint: observation.checkpoint,
    });
    await audit(p,provider,'start','ok',sessionId,observation.url,started);
    return { session, observation };
  } catch (error) {
    await Promise.allSettled([desktop ? undefined : client?.terminate(), terminateBrowserSession(sessionId,userId),
      audit(p,provider,'start','failed',sessionId,undefined,started)]);
    throw error;
  }
}

async function persistCommandResult(sessionId: string, result: BrowserCommandResult): Promise<void> {
  await updateBrowserSession(sessionId, {
    expiresAt: result.expiresAt,
    state: result.state,
    pendingCheckpoint: result.checkpoint,
    currentUrl: result.observation?.url,
    pageTitle: result.observation?.title,
    lastAriaJson: null,
  });
}

// ============ browser_task_start ============

export const browserTaskStartTool: ToolDefinition = {
  name: 'browser_task_start',
  displayName: 'Start Browser Task',
  description: 'Open a live browser session to complete an interactive web task',
  category: 'autonomous',
  definition: {
    type: 'function',
    function: {
      name: 'browser_task_start',
      description:
        'For an explicitly shared Desktop tab omit startUrl and read the approved snapshot. For Cloud start an interactive browser session for a task that requires live, stateful web interaction ' +
        '(JS-rendered search results, form filling, multi-step flows, checkout). Returns a sanitized page ' +
        'observation: URL, title, accessibility tree, and optionally a screenshot. Only call this when ' +
        'stateless search/extract tools cannot complete the task. Never enter passwords, OTPs, CAPTCHAs, or ' +
        'payment data — those pause the session for user takeover.',
      parameters: {
        type: 'object',
        properties: {
          task: {
            type: 'string',
            description: 'Short description of the goal (e.g., "Find a hotel in Boston and reach checkout").',
          },
          startUrl: {
            type: 'string',
            description: 'Optional URL to navigate to first. Use a public HTTPS website.',
          },
        },
        required: ['task'],
      },
    },
  },
  defaultConfig: {
    allowlist: '',
    screenshotEnabled: true,
    desktopScroll: false, fileTransfers: false, autoEnabled: true, desktopEnabled: false, cloudEnabled: true, desktopInternal: false, readOnly: true,
    sessionTtlMinutes: 15,
  },
  configSchema: {
    type: 'object',
    properties: {
      desktopScroll: { type:'boolean', title:'Allow scroll requests in the desktop companion', default:false },
      fileTransfers: { type:'boolean', title:'Allow reviewed plain text file transfers during cloud takeover', default:false },
      autoEnabled: { type: 'boolean', title: 'Allow automatic browser routing', default: true },
      desktopEnabled: { type: 'boolean', title: 'Enable desktop snapshots', default: false },
      desktopOrganizations: { type: 'string', title: 'Desktop organization IDs (comma separated, empty for all)' },
      desktopInternal: { type: 'boolean', title: 'Allow explicitly listed private desktop hosts', default: false },
      cloudEnabled: { type: 'boolean', title: 'Enable cloud worker', default: true },
      readOnly: { type: 'boolean', title: 'Limit cloud agent to observation and navigation', default: true },
      allowlist: {
        type: 'string',
        title: 'Desktop and saved sign-in hosts',
        description: 'Comma-separated hosts for Desktop and saved sign-ins. Public Cloud browsing uses the shared blocklist.',
        default: '',
      },
      screenshotEnabled: {
        type: 'boolean',
        title: 'Include screenshots',
        description: 'Include a screenshot with form fields and embedded frames masked. Other visible text may appear.',
      },
      sessionTtlMinutes: {
        type: 'number',
        title: 'Session TTL (minutes)',
        description: 'Idle timeout before the session expires.',
      },
    },
  },
  validateConfig: (config: Record<string, unknown>): ValidationResult => {
    const errors: string[] = [];
    if (
      config.allowlist !== undefined &&
      config.allowlist !== null &&
      typeof config.allowlist !== 'string' &&
      !Array.isArray(config.allowlist)
    ) {
      errors.push('Allowed domains must be a comma-separated string or an array of strings');
    }
    for (const key of ['profilesEnabled','backgroundEnabled','schedulesEnabled','comparisonsEnabled','champEnabled','champThreatFeed','champDisableRendering','handoffsEnabled','devEnabled','devReviewsEnabled','devReviewChatEnabled','devReviewChampEnabled','sitePrototypesEnabled','devChangesEnabled','devWebsitesEnabled','devAuditsEnabled','devGitEnabled','devDesktopEnabled','devSandboxEnabled','desktopScroll','fileTransfers','autoEnabled','cloudEnabled','desktopEnabled','desktopInternal','screenshotEnabled','readOnly']) {
      if (config[key] !== undefined && typeof config[key] !== 'boolean') errors.push(key + ' must be a boolean');
    }
    try { browserHosts(config.allowlist); champBlocks(config.champBlockedHosts); }
    catch (error) { errors.push((error as Error).message); }
    try { timeoutMs(config.sessionTtlMinutes); }
    catch { errors.push('Session timeout must be positive and at most 35791 minutes'); }
    return { valid: errors.length === 0, errors };
  },
  execute: async (args, options?: ToolExecutionOptions): Promise<string> => {
    try {
      const userId = await resolveDbUserId();
      const threadId = (options?.threadId || getRequestContext().threadId) ?? null;
      const { session, observation } = await startBrowserSession(userId, threadId,
        typeof args.task === 'string' ? args.task : null,
        typeof args.startUrl === 'string' ? args.startUrl.trim() : undefined,
        getRequestContext().browserMode, getRequestContext().desktopGrant, getRequestContext().userMessage, getRequestContext().browserModel ?? '');
      getRequestContext().browserSessionId = session.sessionId;
      return JSON.stringify({ success: true, browserSession: { ...session, grantId: undefined },
        observation: recordEvidence(getRequestContext().browserEvidence, observation, session) });
    } catch (err) {
      if (err instanceof BrowserPolicyError) return fail(err.message === 'Website not permitted.' ? 'BROWSER_HOST_DENIED' : 'BROWSER_DISABLED', err.message);
      return fail('BROWSER_EXECUTION_ERROR', 'Browser startup failed. Check Chromium readiness in Browser administration.');
    }
  },
};

// ============ browser_task_continue ============

export const browserTaskContinueTool: ToolDefinition = {
  name: 'browser_task_continue',
  displayName: 'Continue Browser Task',
  description: 'Perform an action (observe, navigate, click, fill, select) on a live browser session',
  category: 'autonomous',
  definition: {
    type: 'function',
    function: {
      name: 'browser_task_continue',
      description:
        'Use observe after handback. Desktop reads the approved snapshot and can queue scrolling when enabled. Scrolling does not refresh the shared snapshot. Cloud can navigate and, when enabled, scroll or wait. ' +
        'Use the latest expectedRevision and only selectors in that observation. Interactive steps need review in the viewer. ' +
        'On a checkpoint or review request stop calling tools and tell the user what is pending. Never infer success from a click. ' +
        'Use takeover for private values, transfers, sending or submission. Never pass credentials as tool arguments.',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Use "active" for the currently selected browser or the session id returned by browser_task_start in this turn.' },
          action: {
            type: 'object',
            description: 'The action to perform.',
            properties: {
              type: { type: 'string', enum: ['observe', 'navigate', 'click', 'fill', 'select', 'hover', 'scroll', 'key', 'wait', 'back', 'forward', 'reload', 'switchTab'] },
              url: { type: 'string', description: 'For navigate.' },
              deltaY: { type:'integer', minimum:-1600, maximum:1600, description:'Signed vertical pixels for scroll.' },
              key: { type:'string', enum:['Tab','Shift+Tab'] },
              text: { type:'string', description:'Visible text to wait for, up to five seconds.' },
              tabId: { type:'string', description:'Request a switch to a tab through the viewer.' },
              offset: { type: 'integer', minimum: 0, description: 'For observe, pass nextOffset to read more controls.' },
              expectedRevision: { type: 'string', description: 'Required for all actions except observe and initial navigation.' },
              selector: { type: 'string', description: 'Exact observed control selector for click, fill, select, hover or wait.' },
              value: { type: 'string', description: 'Value for fill/select.' },
            },
            required: ['type'],
          },
        },
        required: ['sessionId', 'action'],
      },
    },
  },
  defaultConfig: { screenshotEnabled: true },
  configSchema: {
    type: 'object',
    properties: {
      screenshotEnabled: {
        type: 'boolean',
        title: 'Include screenshots',
        description: 'Mask form fields and frames. Public domain restrictions are checked when the session starts.',
      },
    },
  },
  validateConfig: (config: Record<string, unknown>): ValidationResult => {
    const valid = config.screenshotEnabled === undefined || typeof config.screenshotEnabled === 'boolean';
    return { valid, errors: valid ? [] : ['Screenshot setting must be a boolean'] };
  },
  execute: async (args): Promise<string> => {
    try {
      const ctx = getRequestContext();
      const sessionId = args.sessionId === 'active' || !args.sessionId
        ? ctx.browserSessionId : typeof args.sessionId === 'string' ? args.sessionId : undefined;
      if (!sessionId) return fail('VALIDATION_ERROR', 'sessionId is required');
      if (!validAction(args.action)) {
        return fail('VALIDATION_ERROR', 'Invalid browser action. Observe again and supply the latest expectedRevision.');
      }

      const userId = await resolveDbUserId();
      const session = await getBrowserSessionForUser(sessionId, userId);
      if (!session) {
        return fail('NOT_FOUND', 'Browser session not found or not owned by the current user.');
      }

      if (session.threadId !== (ctx.threadId ?? null) || ctx.browserMode === 'off' ||
          (ctx.browserMode === 'cloud' && session.provider !== 'cloud') ||
          ((ctx.browserMode === 'desktop' || ctx.desktopGrant) && session.provider !== 'desktop') ||
          (session.provider === 'desktop' && session.grantId !== ctx.desktopGrant)) {
        return fail('BROWSER_DISABLED', 'The selected browser does not match this session.');
      }
      const result = await command(userId,session,args.action,true,ctx.browserMode ?? 'auto',ctx.browserModel ?? '');
      await persistCommandResult(sessionId, result);

      return JSON.stringify({
        success: result.success,
        state: result.state,
        checkpoint: result.checkpoint,
        message: result.message,
        observation: recordEvidence(ctx.browserEvidence, result.observation, result.success ? session : undefined),
        sessionId,
      });
    } catch (err) {
      if (err instanceof BrowserPolicyError) return fail(err.message === 'Website not permitted.' ? 'BROWSER_HOST_DENIED' : 'BROWSER_DISABLED', err.message);
      return fail('BROWSER_EXECUTION_ERROR', 'Browser request failed. Check the session and try again.');
    }
  },
};
