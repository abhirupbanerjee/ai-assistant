import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getRedisClient } from '../redis';
import { decrypt, encrypt, isEncryptionConfigured } from '../encryption';
import { audit, policy, temporaryDesktopOrigin, type Scope } from './policy';
import { BrowserPolicyError } from './routing';
import type { BrowserObservation } from '../../types/browser';

const lifetime = 300;
const token = () => randomBytes(24).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const key = (id: string) => 'browser:desktop:' + id;
const invalid = () => new BrowserPolicyError('Desktop share unavailable. Pair and review the tab again.');
interface PairScope extends Scope { revision: string; }
type Duration = 'once' | 'minutes';
interface Site { origin:string; state:'pending' | Duration; expires?:number }
interface Pending extends PairScope { id:string; recipient:string; site?:Site; target?:string }
interface Grant extends PairScope { temporary?:Duration; id: string; expires: number; device: string; tab: string; origin: string; }

export async function challenge(userId: number, threadId: string, recipient: string, target?:string) {
  const access = await policy(userId, threadId, 'desktop', true);
  const {organizationId,revision} = access;
  if (!isEncryptionConfigured()) throw new BrowserPolicyError('Desktop encryption is not configured.');
  const code = token();
  const id = randomUUID();
  const redis = await getRedisClient();
  const pending: Pending = { userId, organizationId, threadId, id, recipient, revision };
  if (target !== undefined) {
    try { pending.target = access.origin(target); }
    catch (error) {
      if (!(error instanceof BrowserPolicyError)) throw error;
      pending.site = {origin:await temporaryDesktopOrigin(access,target),state:'pending'};
      await audit(pending,'desktop','site','requested',undefined,target);
    }
  }
  await redis.multi().setEx(key(hash(code)), 120, JSON.stringify(pending))
    .setEx(key(id)+':pending',120,hash(code)).exec();
  await audit({userId, organizationId, threadId}, 'desktop', 'pair', 'requested');
  return { code, id, site:pending.site };
}

function clean(value: unknown, max: number) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

async function pendingAccess(pending:Pending) {
  const access = await policy(pending.userId,pending.threadId,'desktop',true);
  if (pending.organizationId !== access.organizationId || pending.revision !== access.revision) throw invalid();
  return access;
}

// A later inspect, revoke or consuming the pairing link wins over stale writes.
// Preserve the original two-minute pairing deadline even on repeated polls.
async function updatePending(digest:string, raw:string, pending:Pending) {
  const result = await (await getRedisClient()).eval(
    "if redis.call('get',KEYS[1]) == ARGV[1] then redis.call('set',KEYS[1],ARGV[2],'KEEPTTL'); return 1 end return 0",
    {keys:[key(digest)],arguments:[raw,JSON.stringify(pending)]});
  if (result !== 1) throw invalid();
}

async function ownedPending(userId:number,threadId:string,id:string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw invalid();
  const redis = await getRedisClient();
  const digest = await redis.get(key(id)+':pending');
  if (!digest) return;
  const raw = await redis.get(key(digest));
  if (!raw) throw invalid();
  const pending:Pending = JSON.parse(raw);
  if (pending.id!==id || pending.userId!==userId || pending.threadId!==threadId) throw invalid();
  return {pending,digest,raw};
}

export async function desktopStatus(userId:number,threadId:string,id:string) {
  const pair = await ownedPending(userId,threadId,id);
  if (pair) {
    await pendingAccess(pair.pending);
    return {pending:true,site:pair.pending.site};
  }
  const grant = await ownedGrant(userId,threadId,id);
  return {origin:grant.origin,expires:grant.expires,temporary:grant.temporary};
}

// Only the authenticated chat endpoint can decide. The extension's pairing
// secret alone can request access, never grant it.
export async function decideSite(userId:number,threadId:string,id:string,origin:string,choice:unknown) {
  const pair = await ownedPending(userId,threadId,id);
  if (!pair || !pair.pending.site || pair.pending.site.origin!==origin ||
      pair.pending.site.state!=='pending' || (choice!=='once' && choice!=='minutes' && choice!=='deny')) throw invalid();
  const {pending,digest,raw} = pair;
  const access = await pendingAccess(pending);
  if (choice==='deny') {
    if (!await (await getRedisClient()).eval(
      "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1],KEYS[2]) else return 0 end",
      {keys:[key(digest),key(id)+':pending'],arguments:[raw]})) throw invalid();
    await audit(pending,'desktop','site','denied',undefined,origin);
    return {denied:true};
  }
  await temporaryDesktopOrigin(access,origin);
  pending.site = {origin,state:choice,expires:Date.now()+(choice==='once'?lifetime:900)*1000};
  await updatePending(digest,raw,pending);
  await audit(pending,'desktop','site',choice==='once'?'allowed_once':'allowed_15min',undefined,origin);
  return {site:pending.site};
}

/** No content or recipient is exchanged while an exact site decision is pending. */
export async function inspectPair(code: string, url: string) {
  const redis = await getRedisClient();
  const digest = hash(code);
  const raw = await redis.get(key(digest));
  if (!raw) throw invalid();
  const pending: Pending = JSON.parse(raw);
  const p = await pendingAccess(pending);
  if (pending.target && pending.target!==url) throw invalid();
  if (!pending.site) {
    try { return {recipient:pending.recipient,origin:p.origin(url),images:p.images}; }
    catch (error) {
      if (!(error instanceof BrowserPolicyError)) throw error;
      pending.site={origin:await temporaryDesktopOrigin(p,url),state:'pending'};
      await updatePending(digest,raw,pending);
      await audit(pending,'desktop','site','requested',undefined,url);
    }
  }
  if (pending.site.origin!==url) throw invalid();
  if (pending.site.state==='pending') return {pending:true,origin:url};
  if (!pending.site.expires || pending.site.expires<=Date.now()) throw invalid();
  return {recipient:pending.recipient,origin:await temporaryDesktopOrigin(p,url),images:p.images,
    temporary:pending.site.state,expires:pending.site.expires};
}

export async function approve(code: string, data: Record<string, unknown>) {
  const redis = await getRedisClient();
  const raw = await redis.getDel(key(hash(code)));
  if (!raw) throw invalid();
  const pending: Pending = JSON.parse(raw);
  if (await redis.getDel(key(pending.id)+':pending') !== hash(code)) throw invalid();
  const p = await pendingAccess(pending);
  const site = pending.site;
  if (pending.target && pending.target!==data.origin) throw invalid();
  if (site?.state==='pending') throw invalid();
  if (site && (site.origin!==data.origin || !site.expires || site.expires<=Date.now())) throw invalid();
  const origin = site ? await temporaryDesktopOrigin(p,site.origin) : p.origin(String(data.origin));
  const expires = site?.expires ?? Date.now()+lifetime*1000;
  const ttl = Math.ceil((expires-Date.now())/1000);
  if (ttl<=0) throw invalid();
  const screenshot = clean(data.image, 1500001);
  if (screenshot && (!p.images || screenshot.length > 1500000 || !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/=]+$/.test(screenshot))) throw invalid();
  const tables = Array.isArray(data.tables) ? data.tables.slice(0,5).map(rows =>
    Array.isArray(rows) ? rows.slice(0,40).map(row => Array.isArray(row) ? row.slice(0,12).map(cell => clean(cell,120)) : []) : []) : [];
  if (JSON.stringify(tables).length > 24000) throw invalid();
  const secret = token();
  const grant: Grant = { id:pending.id, userId:pending.userId, threadId:pending.threadId,
    organizationId:pending.organizationId, revision:p.revision, origin, device: hash(secret), tab: clean(data.tab,64), expires, temporary:site?.state };
  const observation: BrowserObservation = { url: origin, title: clean(data.title,160), text: clean(data.text,12000),
    observedAt: new Date().toISOString(), revision: grant.id, tables, aria: [], screenshotDataUrl: screenshot || undefined,
    state: 'observing', checkpoint: null, message: 'Read-only snapshot approved by the user. Cite the origin and capture time.' };
  await redis.multi().setEx(key(grant.id), ttl, JSON.stringify(grant))
    .setEx(key(grant.id)+':data', ttl, encrypt(JSON.stringify(observation)))
    .setEx(key(grant.id)+':live', 20, grant.device).exec();
  await audit(grant, 'desktop', 'share', 'approved', undefined, origin);
  return { id: grant.id, secret, expires: grant.expires };
}

async function lookup(id: string): Promise<Grant> {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw invalid();
  const redis = await getRedisClient();
  const raw = await redis.get(key(id));
  if (!raw) throw invalid();
  const grant: Grant = JSON.parse(raw);
  if (grant.id !== id || grant.expires <= Date.now()) throw invalid();
  return grant;
}

async function remove(grant: Grant) {
  const id = key(grant.id);
  await (await getRedisClient()).del([id,id+':live',id+':data',id+':step',id+':task']);
  await audit(grant,'desktop','revoke','ended',undefined,grant.origin);
}

// Admin handles are one-way references, never usable as chat grants.
// Read only the short-lived metadata keys, never snapshot payloads or secrets.
async function* desktopShares() {
  const redis = await getRedisClient();
  const seen = new Set<string>();
  for await (const name of redis.scanIterator({ MATCH: key('?'.repeat(36)), COUNT: 200 })) {
    const id = name.slice(key('').length);
    if (seen.has(id)) continue;
    seen.add(id);
    const grant = await lookup(id).catch(error => {
      if (!(error instanceof BrowserPolicyError)) throw error;
    });
    if (grant) yield grant;
  }
}

export async function listShares() {
  const shares = [];
  for await (const grant of desktopShares()) {
    shares.push({ handle: hash(grant.id), user: grant.userId, org: grant.organizationId,
      origin: grant.origin, expires: grant.expires });
  }
  return shares;
}

export async function revokeShare(handle: string) {
  for await (const grant of desktopShares()) {
    if (hash(grant.id) === handle) {
      await remove(grant);
      return { id: grant.id, organizationId: grant.organizationId };
    }
  }
  throw invalid();
}

async function validateGrant(grant: Grant) {
  try {
    const p = await policy(grant.userId, grant.threadId, 'desktop', true);
    if (p.revision !== grant.revision || p.organizationId !== grant.organizationId ||
        (grant.temporary ? await temporaryDesktopOrigin(p,grant.origin) : p.origin(grant.origin)) !== grant.origin) throw invalid();
  } catch (error) {
    // Discard the encrypted snapshot as well as the lease on a policy denial.
    if (error instanceof BrowserPolicyError) await remove(grant);
    throw error;
  }
}

interface DesktopStep { token:string; deltaY:number; expires:number }

export async function requestDesktopStep(scope:Scope, id:string, deltaY:number) {
  const grant = await ownedGrant(scope.userId,scope.threadId,id);
  if (grant.organizationId !== scope.organizationId || !Number.isSafeInteger(deltaY) || Math.abs(deltaY)>1600) throw invalid();
  const redis = await getRedisClient();
  const step:DesktopStep = {token:randomUUID(),deltaY,expires:Date.now()+30000};
  if (!await redis.set(key(id)+':step',JSON.stringify(step),{NX:true,EX:30})) {
    throw new BrowserPolicyError('A request is already waiting in the companion.');
  }
  await audit(grant,'desktop',deltaY ? 'scroll' : 'focus','requested',undefined,grant.origin);
}

export async function pulse(id: string, secret: string, stop: boolean, decision?:{token:string;allow:boolean}) {
  const grant = await lookup(id);
  if (grant.device !== hash(secret)) throw invalid();
  if (stop) return remove(grant);
  await validateGrant(grant);
  const redis = await getRedisClient();
  if (!await redis.set(key(id)+':live',grant.device,{XX:true,EX:20})) throw invalid();
  const stepKey = key(id)+':step';
  const raw = await redis.get(stepKey);
  const step:DesktopStep | undefined = raw ? JSON.parse(raw) : undefined;
  if (!decision) return step;
  if (!step || decision.token !== step.token || step.expires <= Date.now() ||
      !await redis.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end",
        {keys:[stepKey],arguments:[raw!]})) throw invalid();
  await audit(grant,'desktop',step.deltaY ? 'scroll' : 'focus',decision.allow?'approved':'declined',undefined,grant.origin);
  return decision.allow ? step : undefined;
}

export async function disconnect(userId: number, threadId: string, id: string) {
  const redis = await getRedisClient();
  const digest = await redis.get(key(id)+':pending');
  if (digest) {
    const value = await redis.get(key(digest));
    if (!value) throw invalid();
    const scope: Pending = JSON.parse(value);
    if (scope.userId !== userId || scope.threadId !== threadId || scope.id!==id) throw invalid();
    await redis.del([key(id)+':pending',key(digest)]);
    if (scope.site) await audit(scope,'desktop','site','cancelled',undefined,scope.site.origin);
    return;
  }
  await ownedGrant(userId,threadId,id,true);
}

export async function ownedGrant(userId: number, threadId: string | null, id: string, revoke = false) {
  const grant = await lookup(id);
  if (grant.userId !== userId || grant.threadId !== threadId) throw invalid();
  if (revoke) { await remove(grant); return grant; }
  await validateGrant(grant);
  if (await (await getRedisClient()).get(key(id)+':live') !== grant.device) throw invalid();
  return grant;
}

export async function readDesktop(scope: Scope, id: string, images: boolean, sessionId?:string) {
  const grant = await ownedGrant(scope.userId,scope.threadId,id);
  const redis = await getRedisClient();
  if (grant.temporary==='once') {
    if (!sessionId || grant.organizationId!==scope.organizationId) throw invalid();
    const binding = key(id)+':task';
    if (!await redis.set(binding,sessionId,{NX:true,EX:lifetime}) && await redis.get(binding)!==sessionId) {
      throw new BrowserPolicyError('One-time access is already in use. Continue that task or request access again.');
    }
  }
  const data = await redis.get(key(id)+':data');
  if (!data || grant.organizationId !== scope.organizationId) throw invalid();
  const observation: BrowserObservation = JSON.parse(decrypt(data));
  if (observation.revision !== id || observation.url !== grant.origin) throw invalid();
  if (!images) delete observation.screenshotDataUrl;
  return { observation, expiresAt: new Date(grant.expires).toISOString() };
}
