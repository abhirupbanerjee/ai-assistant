import { getReadyDb } from '../db/kysely';
import { reserveStart } from './admission';
export { reserveStart } from './admission';
import { resolveActiveOrganizationIdByUserId } from '../org-membership';
import { SiteError } from '../site-hosting/policy';
import { BrowserPolicyError } from './routing';
import { audit, browserSettings } from './policy';

export async function reserveReview(userId: number) {
  const db = await getReadyDb();
  const scope = { userId, organizationId: await resolveActiveOrganizationIdByUserId(userId, db), threadId: null };
  try {
    const revision = await db.transaction().execute(tx => reserveStart(tx, userId, scope.organizationId, 'review'));
    return { ...scope, async recheck() {
      if ((await browserSettings(db)).revision !== revision ||
          await resolveActiveOrganizationIdByUserId(userId, db) !== scope.organizationId) {
        throw new SiteError('REVIEW_POLICY_CHANGED', 409);
      }
    } };
  } catch (e) {
    await audit(scope, 'cloud', 'responsive', 'denied');
    if (e instanceof BrowserPolicyError) throw new SiteError('BROWSER_QUOTA_REACHED', 429);
    throw e;
  }
}
