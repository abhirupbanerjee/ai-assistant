import { policySchema, type Policy, type Summary } from './settings';
import { getRequestContext } from '../request-context';

export async function getPolicy(): Promise<Policy> {
  const { getSetting } = await import('../db/compat/config');
  return readPolicy(await getSetting('artifact-review'));
}

export function readPolicy(value: unknown) {
  // Previous installations may still have the retired cosmetic threshold.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const { minorLimit: _retired, ...settings } = value as Record<string, unknown>;
    return policySchema.parse(settings);
  }
  return policySchema.parse(value ?? {});
}

export function deckSettings<
  T extends {
    reviewerModel?: string;
    reviewEnabled?: boolean;
    autoCorrect?: boolean;
    reviewerFallback?: boolean;
  },
>(legacy: T, policy: Policy) {
  return {
    ...legacy,
    cycles: policy.cycles,
    authorModel: policy.pptxAuthor,
    reviewEnabled: policy.enabled && legacy.reviewEnabled !== false,
    autoCorrect: policy.autoCorrect && policy.cycles > 0 && legacy.autoCorrect !== false,
    reviewerModel: policy.reviewers.pptx ?? legacy.reviewerModel,
    reviewerFallback: policy.reviewers.pptx === undefined ? legacy.reviewerFallback : policy.backupPinned,
  };
}

const key = (org?: number | null) => 'artifacts:history:' + (org ?? 'default');
// Only bounded operational counters. No prompts, filenames, extracted facts or reviewer text.
export async function history(org?: number | null): Promise<Summary[]> {
  if (!process.env.REDIS_URL) return [];
  const { getRedisClient } = await import('../redis');
  const redis = await getRedisClient();
  return (await redis.lRange(key(org), 0, 99)).map((v) => JSON.parse(v));
}
export function recordSummary(row: Summary) {
  console.info('[ArtifactReview]', row);
  if (!process.env.REDIS_URL) return;
  const k = key(getRequestContext().organizationId);
  void import('../redis')
    .then(async ({ getRedisClient }) => {
      const redis = await getRedisClient();
      await redis.multi().lPush(k, JSON.stringify(row)).lTrim(k, 0, 99).expire(k, 604800).exec();
    })
    .catch(() => console.warn('[ArtifactReview] History unavailable'));
}
