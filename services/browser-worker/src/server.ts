/**
 * HTTP server for the browser-worker sidecar.
 *
 * Internal-only service: every endpoint except /health requires
 * `Authorization: Bearer <BROWSER_WORKER_SHARED_SECRET>`. The app is the only
 * caller; user identity and authorization are enforced app-side.
 */

import * as http from 'http';
import * as crypto from 'crypto';
import { parsePublicPolicy } from './public-proxy';
import { loadConfig, WorkerConfig } from './config';
import { logger, setLogLevel } from './logger';
import { isValidInputEvent } from './input';
import { BrowserSessionManager } from './playwright';
import { browserFailure } from './readiness';
import { profilesReady } from './profile';
import { publicRead, publicHostAllowed } from './public-read';
import { siteSmoke } from './site-smoke';
import type { Action, InputEvent, StreamEvent, ViewerControl } from './types';

const config: WorkerConfig = loadConfig();
setLogLevel(config.logLevel);

const manager = new BrowserSessionManager(config.sessionTtlMs);

// Serialize commands, observations, handback and input for each page.
const tails = new Map<string, Promise<void>>();
async function ordered<T extends object>(id: string, work: () => Promise<T>) {
  const result = (tails.get(id) ?? Promise.resolve()).then(async () => ({
    ...await work(), expiresAt: manager.expiresAt(id),
  }));
  const tail = result.then(() => {}, () => {});
  tails.set(id, tail);
  try { return await result; }
  finally { if (tails.get(id) === tail) tails.delete(id); }
}

// ============ Helpers ============

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function isAuthorized(req: http.IncomingMessage): boolean {
  const header = req.headers['authorization'] || '';
  if (!header.startsWith('Bearer ')) return false;
  const token = header.slice('Bearer '.length).trim();
  return safeEqual(token, config.sharedSecret);
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 2_000_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text) as Record<string, unknown>);
      } catch {
        reject(new Error('Request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message, code: status });
}

// isValidInputEvent is imported from ./input (pure, unit-tested module).
// Input payloads are validated here but never logged.

/** Extract `/sessions/<id>[/<op>]` route parts. */
function parseSessionPath(pathname: string): { id: string; op: string | null } | null {
  const m = pathname.match(/^\/sessions\/([^/]+)(?:\/([^/]+))?$/);
  if (!m) return null;
  return { id: decodeURIComponent(m[1]), op: m[2] ?? null };
}

// ============ SSE stream ============

function handleStream(res: http.ServerResponse, sessionId: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const emit = (event: StreamEvent): void => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const sendState = (): void => {
    try {
      const snap = manager.getSnapshot(sessionId);
      emit({ type: 'state', viewer:snap.viewer, takeoverEpoch: snap.takeoverEpoch, state: snap.state, checkpoint: snap.checkpoint, url: snap.url, title: snap.title });
    } catch {
      /* session gone; interval/cleanup handles it */
    }
  };

  let capturing = false;
  const sendFrame = async (): Promise<void> => {
    if (capturing || res.writableEnded || res.writableNeedDrain) return;
    capturing = true;
    try {
      const epoch = manager.getSnapshot(sessionId).takeoverEpoch;
      const dataUrl = await manager.getFrame(sessionId);
      if (manager.getSnapshot(sessionId).takeoverEpoch === epoch && !res.writableEnded) emit({ type: 'frame', dataUrl });
    } catch {
      /* ignore transient screenshot errors */
    } finally {
      capturing = false;
    }
  };

  const onState = (sid: string): void => {
    if (sid === sessionId) sendState();
  };

  const onEnd = (sid: string, state: 'expired' | 'terminated') => {
    if (sid !== sessionId) return;
    emit({ type: 'state', state, checkpoint: null, url: '', title: '' });
    res.end();
  };
  if (!manager.hasSession(sessionId)) return onEnd(sessionId, 'expired');
  manager.on('ended', onEnd);
  manager.on('state', onState);
  sendState();
  void sendFrame();

  const frameTimer = setInterval(() => {
    void sendFrame();
  }, Math.max(config.screenshotIntervalMs, 250));

  const keepAlive = setInterval(() => {
    res.write(': keep-alive\n\n');
  }, 15000);

  res.on('close', () => {
    clearInterval(frameTimer);
    clearInterval(keepAlive);
    manager.off('ended', onEnd);
    manager.off('state', onState);
  });
}

// ============ Routing ============

export async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    // Capability only: never disclose allowlists, secrets, sessions or browsers.
    sendJson(res, 200, { ok: true, capabilities: { siteSmoke: true, responsiveReview: true } });
    return;
  }

  if (!isAuthorized(req)) {
    sendError(res, 401, 'Unauthorized');
    return;
  }

  try {
    if (req.method === 'POST' && url.pathname === '/public-read/hosts') {
      const { hosts } = await readJsonBody(req, 32768);
      if (!Array.isArray(hosts) || hosts.length > 1024 || !hosts.every(h => typeof h === 'string')) {
        return sendError(res, 400, 'Invalid host list');
      }
      return sendJson(res, 200, { allowed: hosts.map(h => publicHostAllowed(h, config.defaultAllowlist)) });
    }
    if (req.method === 'GET' && url.pathname === '/ready') {
      const result = await manager.checkReadiness();
      return sendJson(res, result.ready ? 200 : 503, result);
    }
    const profileAccess=profilesReady() && safeEqual(String(req.headers['x-profile-access'] || ''),process.env.BROWSER_PROFILE_SECRET!);
    if (req.method==='GET' && url.pathname==='/profile-sessions') {
      if (!profileAccess) return sendError(res,403,'Profiles unavailable');
      return sendJson(res,200,{ready:true});
    }
    if (req.method==='POST' && url.pathname==='/profile-sessions') {
      if (!profileAccess) return sendError(res,403,'Profiles unavailable');
      const body=await readJsonBody(req,190000);
      const {sessionId:id,ttlMs}=body;
      if (typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) return sendError(res,400,'Invalid profile');
      if (body.action==='open') {
        if (typeof ttlMs!=='number' || !Number.isSafeInteger(ttlMs) || ttlMs<=0 || ttlMs>2147483647)
          return sendError(res,400,'Invalid timeout');
        const result=await ordered(id,()=>manager.openProfile(id,config.defaultAllowlist,body.binding,body.encrypted,ttlMs));
        return sendJson(res,201,result);
      }
      if (body.action==='remember') return sendJson(res,200,await ordered(id,()=>manager.remember(id,body.epoch)));
      return sendError(res,400,'Invalid profile action');
    }
    if (req.method === 'POST' && (url.pathname === '/public-read' || url.pathname === '/champ-read' || url.pathname === '/comparison-read')) {
      const disconnected = new AbortController();
      res.once('close', () => disconnected.abort());
      try {
        const result = await publicRead(await readJsonBody(req, 8192), config.defaultAllowlist, disconnected.signal, url.pathname === '/comparison-read' ? 'chat' : url.pathname === '/champ-read');
        if (!res.destroyed) sendJson(res, 200, result);
      } catch { if (!res.destroyed) sendError(res, 400, 'Invalid read request'); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/site-smoke') {
      // This endpoint must not pass browser/body diagnostics to the shared logger.
      try {
        const base = process.env.SITE_HOSTING_ENABLED === 'true' ? process.env.SITE_BASE_URL : undefined;
        sendJson(res, 200, await siteSmoke(await readJsonBody(req, 16_384), config.defaultAllowlist, base));
      }
      catch { sendError(res, 400, 'Invalid smoke request'); }
      return;
    }
    if (req.method === 'POST' && (url.pathname === '/sessions' || url.pathname === '/public-sessions')) {
      const body = await readJsonBody(req);
      const sessionId = String(body.sessionId || '');
      if (!sessionId) {
        sendError(res, 400, 'sessionId is required');
        return;
      }
      const publicWeb = url.pathname === '/public-sessions' ? parsePublicPolicy(body.publicWeb) : undefined;
      if (url.pathname === '/public-sessions' && !publicWeb) return sendError(res,400,'Invalid public web policy');
      const allowlist = Array.isArray(body.allowlist)
        ? (body.allowlist as unknown[]).map(String)
        : config.defaultAllowlist;
      const ttlMs = body.ttlMs ?? config.sessionTtlMs;
      if (typeof ttlMs !== 'number' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 2147483647) {
        return sendError(res, 400, 'Invalid session timeout');
      }
      const snapshot = await ordered(sessionId, () => manager.createSession(sessionId, publicWeb ?? allowlist, ttlMs, body.transfers === true));
      sendJson(res, 201, snapshot);
      return;
    }

    const parsed = parseSessionPath(url.pathname);
    if (!parsed) {
      sendError(res, 404, 'Not found');
      return;
    }
    const { id, op } = parsed;
    if (manager.isProfile(id) && !profileAccess) return sendError(res,403,'Profiles unavailable');

    if (req.method === 'DELETE' && op === null) {
      await manager.terminate(id);
      sendJson(res, 200, { success: true });
      return;
    }

    if (req.method === 'GET' && op === 'stream') {
      handleStream(res, id);
      return;
    }

    if (req.method === 'POST' && op === 'observe') {
      const body = await readJsonBody(req);
      const observation = await ordered(id, () => manager.observe(id, Boolean(body.includeScreenshot)));
      sendJson(res, 200, observation);
      return;
    }

    if (req.method === 'POST' && op === 'action') {
      const body = await readJsonBody(req);
      const action = body.action as Action;
      if (!action || typeof action.type !== 'string') {
        sendError(res, 400, 'action is required');
        return;
      }
      const result = await ordered(id, () => manager.deliver(id, action, body.includeScreenshot === true, body.delivery, String(body.policyRevision ?? '')));
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && op === 'control') {
      const body = await readJsonBody(req);
      if (!body.control || typeof body.policyRevision !== 'string') return sendError(res,400,'Invalid control');
      const control = body.control as ViewerControl;
      const revision = body.policyRevision;
      const result = control.type === 'acceptDialog' || control.type === 'dismissDialog'
        ? await manager.answerDialog(id,control,revision)
        : await ordered(id,() => manager.control(id,control,revision));
      sendJson(res,200,result);
      return;
    }

    if (req.method === 'POST' && op === 'input') {
      const body = await readJsonBody(req);
      const events = Array.isArray(body.events) ? body.events : null;
      const epoch = typeof body.epoch === 'number' ? body.epoch : null;
      if (!events || epoch === null || events.length === 0 || events.length > 100) {
        sendError(res, 400, 'events (1..100) and epoch are required');
        return;
      }
      if (!events.every(isValidInputEvent)) {
        sendError(res, 400, 'Malformed input event');
        return;
      }
      const result = await ordered(id, () => manager.applyHumanInput(id, events as InputEvent[], epoch));
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && op === 'takeover') {
      sendJson(res, 200, await ordered(id, () => manager.takeover(id)));
      return;
    }

    if (req.method === 'GET' && op === 'snapshot') {
      sendJson(res, 200, manager.getSnapshot(id));
      return;
    }

    if (req.method === 'POST' && op === 'resume') {
      sendJson(res, 200, await ordered(id, () => manager.resume(id)));
      return;
    }

    sendError(res, 404, 'Not found');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.startsWith('Unknown session') ? 404 : 500;
    logger.warn('Request failed', {
      method: req.method, status,
      ...(url.pathname === '/sessions' && req.method === 'POST'
        ? { operation: 'create_session', reason: browserFailure(err) } : {}),
    });
    sendError(res, status, status === 404 ? 'Unknown session' : 'Browser operation failed');
  }
}

// ============ Bootstrap ============

export const server = http.createServer((req, res) => {
  void handleRequest(req, res);
});

if (require.main === module) {
  server.listen(config.port, () => {
    logger.info('Browser worker listening', { port: config.port });
  });
}

async function shutdown(signal: string): Promise<void> {
  logger.info('Shutting down', { signal });
  server.close();
  await manager.stop();
  process.exit(0);
}

if (require.main === module) {
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}
