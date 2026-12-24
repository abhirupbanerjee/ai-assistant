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
  const diagramKey = 'pptx:architecture:v2:' + fingerprint(identity(s));
  return {
    checkpoint: (key: string, value?: string) =>
      s.messageId ? bounded(prefix + ':batch:' + key, value) : Promise.resolve(undefined),
    async diagram(request: string, slides: Frame[], save?: { digest: string; verified: Set<number> }) {
      if (!enabled || !/architecture/i.test(request)) return;
      if (!save && !/\b(?:revise|revised|update|keep|retain|same)\b/i.test(request)) return;
      let reused: string | undefined;
      const tasks: Promise<void>[] = [];
      for (const [ix, frame] of slides.entries()) {
        if (!/architecture/i.test(frame.title) || !frame.exhibit || frame.exhibit.required?.length ||
            (save && !save.verified.has(ix))) continue;
        for (const [index, graph] of frame.exhibit.blocks.entries()) {
          if (graph.kind !== 'graph' || graph.refs?.length || tasks.length >= 8) continue;
          const signature = (block: typeof graph) => fingerprint([
            frame.exhibit?.section, block.id, block.title, block.direction,
            block.nodes.map(n => [n.id,n.label,n.role,n.detail,n.icon]).sort(),
            block.edges.map(e => [e.from,e.to,e.label]).sort(),
            frame.evidence, frame.claims, frame.speakerNotes,
          ]);
          const key = diagramKey + ':' + signature(graph);
          tasks.push((async () => {
            if (save) {
              await bounded(key, JSON.stringify({ graph, digest: save.digest }), 3600);
              return;
            }
            const cached = await bounded(key);
            if (!cached) return;
            try {
              const data = JSON.parse(cached);
              if (!/^[a-f0-9]{64}$/.test(data.digest)) return;
              const block = exhibitSchema.parse({version:1,blocks:[data.graph]}).blocks[0];
              if (block.kind !== 'graph' || block.refs?.length || signature(block) !== signature(graph)) return;
              const blocks = frame.exhibit!.blocks.slice();
              blocks[index] = block;
              frame.exhibit = {...frame.exhibit!, blocks};
              reused = data.digest;
            } catch { /* Invalid checkpoint. Rebuild from the current authored graph. */ }
          })());
        }
      }
      await Promise.all(tasks);
      return reused;
    },
  };
}
