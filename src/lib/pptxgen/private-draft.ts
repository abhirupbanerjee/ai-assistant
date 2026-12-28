import { serialize, deserialize } from 'node:v8';
import { encrypt, decrypt, isEncryptionConfigured } from '../encryption';
import { fingerprint } from './disposition';
import type { Candidate } from './produce';
import type { DiagramArt } from './mermaid-art';
import type { Story } from './storyboard';

// Temporary server-only checkpoint. Never a thread output, revision or download.
// Only a retry of this exact, authorized export may resume at the review stage.
export type PrivateDraft = {
  read(key: string): Promise<string | undefined>;
  write(key: string, value: string): Promise<void>;
  clear(): Promise<void>;
};
const limit = 16 * 1024 * 1024;

export function privateDraft(scope: unknown[]): PrivateDraft | undefined {
  if (!process.env.REDIS_URL || !isEncryptionConfigured()) return;
  const key = 'pptx:staged:v1:' + fingerprint(scope);
  const connect = async () => (await import('../redis')).getRedisClient();
  async function bestEffort<T>(work: () => Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work(), new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), 1200);
      })]);
    } catch { return undefined; }
    finally { clearTimeout(timer); }
  }
  return {
    read: signature => bestEffort(async () => {
      const data = await (await connect()).get(key);
      if (!data) return;
      const saved = JSON.parse(decrypt(data));
      if (saved.key === key && saved.signature === signature) return saved.body as string;
    }),
    async write(signature, body) {
      await bestEffort(async () => {
        await (await connect()).setEx(key, 900, encrypt(JSON.stringify({key,signature,body})));
      });
    },
    async clear() { await bestEffort(async () => { await (await connect()).del(key); }); },
  };
}

type Media = {
  drawings: Map<string, DiagramArt>;
  images: Map<number, Buffer | undefined>;
};

export async function initialDraft(
  story: Story, store: PrivateDraft | undefined, build: () => Promise<Candidate>, media?: Media,
) {
  if (!store) return build();
  let key: string;
  try {
    // Include all layout, evidence and rendering inputs. The reviewer always
    // runs anew with the current policy, even if the rendering was restored.
    key = fingerprint(JSON.stringify(story, (k, v) =>
      k === 'reviewer' || k === 'signal' ? undefined :
      v instanceof Map || v instanceof Set ? [...v] : v));
    const saved = await store.read(key);
    if (saved && saved.length <= limit * 1.4) {
      const {candidate, assets}: {candidate: Candidate; assets?: Media} = deserialize(Buffer.from(saved, 'base64'));
      const {review, plan, buffer, pdf} = candidate;
      if (Buffer.isBuffer(buffer) && Buffer.isBuffer(pdf) && review.digest === fingerprint(buffer) &&
          review.production?.pdfDigest === fingerprint(pdf) && plan.pages.length === review.pages &&
          !review.receipt && !review.finalReview && review.checks?.render === 'passed') {
        // A safety rebuild must not regenerate artwork or call a remote image service.
        if (media) {
          if (!(assets?.drawings instanceof Map) || !(assets.images instanceof Map))
            throw Error('Missing presentation artwork.');
          for (const [id, image] of assets.images) media.images.set(id, image);
          for (const [id, drawing] of assets.drawings) media.drawings.set(id, drawing);
        }
        return candidate;
      }
    }
  } catch { return build(); }
  const candidate = await build();
  try {
    if (candidate.pdf && candidate.review.checks?.render === 'passed' &&
        candidate.buffer.length + candidate.pdf.length <= limit) {
      const data = serialize({candidate, assets:media});
      if (data.length <= limit) await store.write(key, data.toString('base64'));
    }
  } catch { /* Storage failure must not discard a complete in-memory deck. */ }
  return candidate;
}
