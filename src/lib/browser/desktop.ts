import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { getRedisClient } from '../redis';
import { decrypt, encrypt, isEncryptionConfigured } from '../encryption';
import { audit, policy, type Scope } from './policy';
import { BrowserPolicyError } from './routing';
import type { BrowserObservation } from '../../types/browser';

const lifetime = 300;
const token = () => randomBytes(24).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const key = (id: string) => 'browser:desktop:' + id;
const invalid = () => new BrowserPolicyError('Desktop share unavailable. Pair and review the tab again.');
interface PairScope extends Scope { revision: string; }
interface Grant extends PairScope { id: string; expires: number; device: string; tab: string; origin: string; }

export async function challenge(userId: number, threadId: string, recipient: string) {
  const {organizationId,revision} = await policy(userId, threadId, 'desktop', true);
  if (!isEncryptionConfigured()) throw new BrowserPolicyError('Desktop encryption is not configured.');
  const code = token();
  const id = randomUUID();
  const redis = await getRedisClient();
  await redis.multi().setEx(key(hash(code)), 120, JSON.stringify({ userId, organizationId, threadId, id, recipient, revision }))
    .setEx(key(id)+':pending',120,hash(code)).exec();
  await audit({userId, organizationId, threadId}, 'desktop', 'pair', 'requested');
  return { code, id };
}

function clean(value: unknown, max: number) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Verify eligibility and the intended recipient before transferring any page content. */
export async function inspectPair(code: string, url: string) {
  const redis = await getRedisClient();
  const value = await redis.get(key(hash(code)));
  if (!value) throw invalid();
  const pending: PairScope & {recipient:string} = JSON.parse(value);
  const p = await policy(pending.userId,pending.threadId,'desktop',true);
  if (pending.organizationId !== p.organizationId || pending.revision !== p.revision) throw invalid();
  return {recipient:pending.recipient, origin:p.origin(url), images:p.images};
}

export async function approve(code: string, data: Record<string, unknown>) {
  const redis = await getRedisClient();
  const raw = await redis.getDel(key(hash(code)));
  if (!raw) throw invalid();
  const pending: PairScope & {id: string} = JSON.parse(raw);
  if (await redis.getDel(key(pending.id)+':pending') !== hash(code)) throw invalid();
  const p = await policy(pending.userId, pending.threadId, 'desktop',true);
  if (pending.organizationId !== p.organizationId || pending.revision !== p.revision) throw invalid();
  const origin = p.origin(String(data.origin));
  const screenshot = clean(data.image, 1500001);
  if (screenshot && (!p.images || screenshot.length > 1500000 || !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/=]+$/.test(screenshot))) throw invalid();
  const tables = Array.isArray(data.tables) ? data.tables.slice(0,5).map(rows =>
    Array.isArray(rows) ? rows.slice(0,40).map(row => Array.isArray(row) ? row.slice(0,12).map(cell => clean(cell,120)) : []) : []) : [];
  if (JSON.stringify(tables).length > 24000) throw invalid();
  const secret = token();
  const grant: Grant = { id:pending.id, userId:pending.userId, threadId:pending.threadId,
    organizationId:pending.organizationId, revision:p.revision, origin, device: hash(secret), tab: clean(data.tab,64), expires: Date.now()+lifetime*1000 };
  const observation: BrowserObservation = { url: origin, title: clean(data.title,160), text: clean(data.text,12000),
    observedAt: new Date().toISOString(), revision: grant.id, tables, aria: [], screenshotDataUrl: screenshot || undefined,
    state: 'observing', checkpoint: null, message: 'Read-only snapshot approved by the user. Cite the origin and capture time.' };
  await redis.multi().setEx(key(grant.id), lifetime, JSON.stringify(grant))
    .setEx(key(grant.id)+':data', lifetime, encrypt(JSON.stringify(observation)))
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
  await (await getRedisClient()).del([id,id+':live',id+':data']);
  await audit(grant,'desktop','revoke','ended',undefined,grant.origin);
}

async function validateGrant(grant: Grant) {
  try {
    const p = await policy(grant.userId, grant.threadId, 'desktop', true);
    if (p.revision !== grant.revision || p.organizationId !== grant.organizationId ||
        p.origin(grant.origin) !== grant.origin) throw invalid();
  } catch (error) {
    // Discard the encrypted snapshot as well as the lease on a policy denial.
    if (error instanceof BrowserPolicyError) await remove(grant);
    throw error;
  }
}

export async function pulse(id: string, secret: string, stop: boolean) {
  const grant = await lookup(id);
  if (grant.device !== hash(secret)) throw invalid();
  if (stop) return remove(grant);
  await validateGrant(grant);
  const redis = await getRedisClient();
  if (!await redis.set(key(id)+':live',grant.device,{XX:true,EX:20})) throw invalid();
}

export async function disconnect(userId: number, threadId: string, id: string) {
  const redis = await getRedisClient();
  const digest = await redis.get(key(id)+':pending');
  if (digest) {
    const value = await redis.get(key(digest));
    if (!value) throw invalid();
    const scope: Scope = JSON.parse(value);
    if (scope.userId !== userId || scope.threadId !== threadId) throw invalid();
    await redis.del([key(id)+':pending',key(digest)]);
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

export async function readDesktop(scope: Scope, id: string, images: boolean) {
  const grant = await ownedGrant(scope.userId,scope.threadId,id);
  const data = await (await getRedisClient()).get(key(id)+':data');
  if (!data || grant.organizationId !== scope.organizationId) throw invalid();
  const observation: BrowserObservation = JSON.parse(decrypt(data));
  if (observation.revision !== id || observation.url !== grant.origin) throw invalid();
  if (!images) delete observation.screenshotDataUrl;
  return { observation, expiresAt: new Date(grant.expires).toISOString() };
}
