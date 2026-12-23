import { MAX_SLIDES } from './budget';
import { createHash } from 'node:crypto';
import type { PptxGenToolArgs } from '@/types/pptx-gen';
import { encrypt, decrypt, isEncryptionConfigured } from '../encryption';

type Scope = { organizationId?: number; threadId: string; requestId: string };
type Details = Scope & { author?: string; request: string; maxSlides: number; args: PptxGenToolArgs };
type Failure = {
  stage?: string;
  errorCode?: string;
  slide?: number;
  affected?: number[];
  retryable?: boolean;
};
const TTL = 3600;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const key = (scope: Scope) =>
  'presentation:failure:' +
  hash(JSON.stringify([scope.organizationId ?? null, scope.threadId, scope.requestId]));
export function failureInfo(args: PptxGenToolArgs, failure: Failure, requestId: string) {
  const slides = Array.isArray(args?.slides) ? args.slides : [];
  return {
    requestId,
    stage: failure.stage,
    errorCode: failure.errorCode,
    slide: failure.slide,
    affected: failure.affected,
    retryable: failure.retryable,
    slides: slides.length,
    fingerprint: hash(JSON.stringify(args) ?? ''),
    dimensions: slides
      .slice(0, MAX_SLIDES)
      .map((s) => ({
        blocks: s?.exhibit?.blocks?.length,
        rows: s?.tableData?.rows?.length,
        categories: s?.chartData?.categories?.length,
        steps: s?.processData?.steps?.length,
      }))
      .map((item) => Object.fromEntries(Object.entries(item).filter(([, v]) => Number.isSafeInteger(v)))),
  };
}
type Store = {
  setEx: (key: string, ttl: number, data: string) => Promise<unknown>;
  get: (key: string) => Promise<string | null>;
};
async function storage(): Promise<Store> {
  const { getRedisClient } = await import('../redis');
  return getRedisClient();
}
// Only the explicit diagnostics setting permits storing content. Never use the
// plaintext development fallback. A diagnostic outage cannot break exports.
export async function saveReplay(details: Details, store?: Store) {
  if (!isEncryptionConfigured()) return 'no-key';
  try {
    const payload = JSON.stringify(details);
    if (Buffer.byteLength(payload) > 1024 * 1024) return 'oversize';
    const data = encrypt(payload);
    const write = async () => {
      await (store ?? (await storage())).setEx(key(details), TTL, data);
      return 'saved';
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        write(),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), 750);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return 'unavailable';
  }
}

// Offline operator tooling only. No public retrieval route.
export async function readReplay(scope: Scope, store?: Store): Promise<Details | undefined> {
  const data = await (store ?? (await storage())).get(key(scope));
  if (!data) return;
  const details = JSON.parse(decrypt(data)) as Details;
  if (key(details) !== key(scope)) throw Error('Unexpected presentation scope');
  return details;
}
