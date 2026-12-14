/**
 * Browser Automation Tools — browser_task_start / browser_task_continue.
 *
 * These tools drive the isolated browser-worker sidecar through the narrow
 * transport interface in `src/lib/browser/`. They are admin/category-gated via
 * tool_configs and disabled by default. Sensitive data (passwords, OTPs,
 * CAPTCHAs, payment details) never passes through these tools — the worker
 * refuses those fields and the checkpoint machine hands control to the user.
 */

import { getToolConfig } from '../db/compat/tool-config';
import { getRequestContext } from '../request-context';
import {
  createBrowserSession,
  terminateBrowserSession,
  expireStaleBrowserSessions,
  getBrowserSessionForUser,
  getUserByEmail,
  updateBrowserSession,
} from '../db/compat';
import { getBrowserWorkerClient, isBrowserWorkerConfigured } from '../browser/client';
import type { ToolDefinition, ValidationResult, ToolExecutionOptions } from '../tools';
import type { BrowserAction, BrowserCommandResult } from '@/types/browser';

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

/**
 * Coerce an allowlist config value into a clean string array. The admin Tools
 * UI stores generic fields as raw strings, so this tolerates a comma-separated
 * string, a pasted JSON array string, or an actual array.
 */
export function coerceAllowlist(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    return value.map(String).map((s) => s.trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return coerceAllowlist(parsed);
      } catch {
        /* fall through to comma split */
      }
    }
    return trimmed.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function timeoutMs(minutes: unknown): number {
  if (minutes === undefined) return DEFAULT_TTL_MS;
  const ms = typeof minutes === 'number' ? minutes * 60000 : NaN;
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 2147483647) throw new Error('Invalid session timeout');
  return ms;
}

export class BrowserPolicyError extends Error {}

export async function startBrowserSession(userId: number, threadId: string | null, task: string | null, startUrl?: string) {
  const cfg = await getToolConfig('browser_task_start');
  if (!cfg?.isEnabled) throw new BrowserPolicyError('Browser automation is disabled.');
  const allowlist = coerceAllowlist(cfg.config.allowlist);
  if (!allowlist.length) throw new BrowserPolicyError('No allowed browser domains configured.');
  const ttlMs = timeoutMs(cfg.config.sessionTtlMinutes);
  const client = getBrowserWorkerClient();
  await expireStaleBrowserSessions();
  const { sessionId } = await createBrowserSession({ userId, threadId, task, allowlist, expiresInMs: ttlMs });
  try {
    const snap = await client.createSession(sessionId, allowlist, ttlMs);
    const result = await client.executeAction(sessionId,
      startUrl ? { type: 'navigate', url: startUrl } : { type: 'observe' },
      cfg.config.screenshotEnabled !== false);
    if (!result.success || !result.observation) throw new Error(result.message || 'Browser startup failed');
    const observation = result.observation;
    const session = await updateBrowserSession(sessionId, {
      workerSessionId: snap.workerSessionId,
      expiresAt: result.expiresAt,
      state: observation.state,
      currentUrl: observation.url,
      pageTitle: observation.title,
      pendingCheckpoint: observation.checkpoint,
      lastAriaJson: JSON.stringify(observation.aria),
    });
    return { session, observation };
  } catch (error) {
    await Promise.allSettled([client.terminate(sessionId), terminateBrowserSession(sessionId, userId)]);
    throw error;
  }
}

function isValidAction(action: unknown): action is BrowserAction {
  if (!action || typeof action !== 'object') return false;
  const a = action as Record<string, unknown>;
  if (a.type === 'observe') return true;
  if (a.type === 'navigate') return typeof a.url === 'string';
  if (a.type === 'click' || a.type === 'fill' || a.type === 'select') {
    return typeof a.selector === 'string' && (a.type === 'click' || typeof a.value === 'string');
  }
  return false;
}

async function persistCommandResult(sessionId: string, result: BrowserCommandResult): Promise<void> {
  await updateBrowserSession(sessionId, {
    expiresAt: result.expiresAt,
    state: result.state,
    pendingCheckpoint: result.checkpoint,
    currentUrl: result.observation?.url ?? null,
    pageTitle: result.observation?.title ?? null,
    lastAriaJson: result.observation ? JSON.stringify(result.observation.aria) : undefined,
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
        'Start an interactive browser session for a task that requires live, stateful web interaction ' +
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
            description: 'Optional URL to navigate to first. Must be on an allowed domain.',
          },
        },
        required: ['task'],
      },
    },
  },
  defaultConfig: {
    allowlist: '',
    screenshotEnabled: true,
    sessionTtlMinutes: 15,
  },
  configSchema: {
    type: 'object',
    properties: {
      allowlist: {
        type: 'string',
        title: 'Allowed domains',
        description: 'Comma-separated list of domains (e.g., booking.com, *.booking.com). Empty = disabled.',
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
    try { timeoutMs(config.sessionTtlMinutes); }
    catch { errors.push('Session timeout must be positive and at most 35791 minutes'); }
    return { valid: errors.length === 0, errors };
  },
  execute: async (args, options?: ToolExecutionOptions): Promise<string> => {
    try {
      if (!isBrowserWorkerConfigured()) {
        return fail('BROWSER_NOT_CONFIGURED', 'Browser worker is not configured. Ask an administrator to enable browser automation.');
      }

      const userId = await resolveDbUserId();
      const threadId = (options?.threadId || getRequestContext().threadId) ?? null;
      const { session, observation } = await startBrowserSession(userId, threadId,
        typeof args.task === 'string' ? args.task : null,
        typeof args.startUrl === 'string' ? args.startUrl.trim() : undefined);
      return JSON.stringify({ success: true, browserSession: session, observation });
    } catch (err) {
      if (err instanceof BrowserPolicyError) return fail('BROWSER_DISABLED', err.message);
      return fail('BROWSER_EXECUTION_ERROR', err instanceof Error ? err.message : String(err));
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
        'Perform one action on an existing browser session: observe the current page after handback, navigate to a URL, click an element, fill a ' +
        'non-sensitive field, or select an option. Returns the resulting sanitized observation and any ' +
        'checkpoint transition (needs_form_input, takeover, final_confirm). If the action is irreversible ' +
        '(booking/payment/purchase), the session enters final_confirm and requires the user to confirm.',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'The browser session id from browser_task_start.' },
          action: {
            type: 'object',
            description: 'The action to perform.',
            properties: {
              type: { type: 'string', enum: ['observe', 'navigate', 'click', 'fill', 'select'] },
              url: { type: 'string', description: 'For navigate.' },
              offset: { type: 'integer', minimum: 0, description: 'For observe, pass nextOffset to read more controls.' },
              selector: { type: 'string', description: 'CSS selector for click/fill/select.' },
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
        description: 'Mask form fields and frames. Allowed domains are set when the session starts.',
      },
    },
  },
  validateConfig: (config: Record<string, unknown>): ValidationResult => {
    const valid = config.screenshotEnabled === undefined || typeof config.screenshotEnabled === 'boolean';
    return { valid, errors: valid ? [] : ['Screenshot setting must be a boolean'] };
  },
  execute: async (args): Promise<string> => {
    try {
      if (!isBrowserWorkerConfigured()) {
        return fail('BROWSER_NOT_CONFIGURED', 'Browser worker is not configured.');
      }

      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : '';
      if (!sessionId) return fail('VALIDATION_ERROR', 'sessionId is required');
      if (!isValidAction(args.action)) {
        return fail('VALIDATION_ERROR', 'A valid action object is required (type: observe|navigate|click|fill|select).');
      }

      const userId = await resolveDbUserId();
      const session = await getBrowserSessionForUser(sessionId, userId);
      if (!session) {
        return fail('NOT_FOUND', 'Browser session not found or not owned by the current user.');
      }

      const client = getBrowserWorkerClient();
      const cfg = await getToolConfig('browser_task_continue');
      if (!cfg?.isEnabled) return fail('BROWSER_DISABLED', 'Browser commands are disabled.');
      const result = await client.executeAction(sessionId, args.action, cfg.config.screenshotEnabled !== false);
      await persistCommandResult(sessionId, result);

      return JSON.stringify({
        success: result.success,
        state: result.state,
        checkpoint: result.checkpoint,
        message: result.message,
        observation: result.observation,
        sessionId,
      });
    } catch (err) {
      return fail('BROWSER_EXECUTION_ERROR', err instanceof Error ? err.message : String(err));
    }
  },
};
