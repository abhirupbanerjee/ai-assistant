import { encrypt, decrypt, isEncryptionConfigured } from '../encryption';
import { fingerprint } from './disposition';
import type { RequestContext } from '../request-context';
import type { Frame } from './storyboard';
import { exhibitSchema } from './planning';

type Scope = Pick<
  RequestContext,
  'organizationId' | 'userId' | 'threadId' | 'messageId' | 'exportIndex' | 'browserUserId'
>;
const identity = (s: Scope) => [s.organizationId, s.userId ?? s.browserUserId, s.threadId];
const target = (s: Scope) => [...identity(s), s.messageId, s.exportIndex ?? 0];
// Scoped operational checkpoints expire independently of optional failed-deck replay.
// No raw prompt, source passage or image is stored.
export function runState(s: Scope, policy: unknown) {
  const enabled = !!(
    process.env.REDIS_URL &&
    s.threadId &&
    (s.userId || s.browserUserId) &&
    isEncryptionConfigured()
  );
  const prefix = 'pptx:v2:' + fingerprint([target(s), policy]);
  async function storage(key: string, value?: string, seconds = 900) {
    if (!enabled) return;
    const { getRedisClient } = await import('../redis');
    const client = await getRedisClient();
    if (value !== undefined) {
      if (value.length <= 64000) await client.setEx(key, seconds, encrypt(value));
      return;
    }
    const raw = await client.get(key);
    return raw ? decrypt(raw) : undefined;
  }
  async function bounded(key: string, value?: string, seconds?: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        storage(key, value, seconds),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 500);
        }),
      ]);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
    }
  }
  const diagramKey = 'pptx:architecture:' + fingerprint(identity(s));
  return {
    checkpoint: (key: string, value?: string) =>
      s.messageId ? bounded(prefix + ':batch:' + key, value) : Promise.resolve(undefined),
    async diagram(request: string, slides: Frame[], save?: { digest: string; verified: Set<number> }) {
      if (!enabled || !/architecture/i.test(request)) return;
      const ix = slides.findIndex(
        (p) => /architecture/i.test(p.title) && p.exhibit?.blocks.some((b) => b.kind === 'graph'),
      );
      if (ix < 0) return;
      const frame = slides[ix],
        graph = frame.exhibit?.blocks.find((b) => b.kind === 'graph');
      if (!graph || graph.kind !== 'graph' || graph.refs?.length || frame.exhibit?.required?.length) return;
      const key = fingerprint([
        graph.nodes.map((n) => [n.id, n.label, n.role, n.detail]).sort(),
        graph.edges.map((e) => [e.from, e.to, e.label]).sort(),
        frame.evidence,
        frame.claims,
        frame.speakerNotes,
      ]);
      if (save) {
        if (save.verified.has(ix))
          await bounded(diagramKey, JSON.stringify({ key, graph, digest: save.digest }), 3600);
        return;
      }
      if (!/\b(?:revise|revised|update|keep|retain|same)\b/i.test(request)) return;
      const cached = await bounded(diagramKey);
      if (!cached) return;
      try {
        const data = JSON.parse(cached);
        if (data.key !== key || !data.digest) return;
        const parsed = exhibitSchema.parse({ version: 1, blocks: [data.graph] });
        if (parsed.blocks[0].kind !== 'graph') return;
        frame.exhibit = {
          ...frame.exhibit!,
          blocks: frame.exhibit!.blocks.map((b) => (b === graph ? parsed.blocks[0] : b)),
        };
        return data.digest as string;
      } catch {
        return;
      }
    },
  };
}
