import { scenarios, verify } from './acceptance';
import { SiteError, siteOrigin } from '../site-hosting/policy';
import { reserveReview } from '../browser/limits';
import { audit } from '../browser/policy';
import { runPreview } from '../site-hosting/preview-smoke';
import { type Solution } from './model';

export async function inspect(owner: number, s: Solution, site: string, head: string, slug: string) {
  const report=await inspectChecks(owner,site,head,slug,scenarios(s));
  return {...report,passed:verify(s).passed&&report.passed};
}
export async function inspectChecks(owner:number,site:string,head:string,slug:string,checks:{question:string;scope:string;expected:string[]}[]) {
  const scope = await reserveReview(owner),
    started = Date.now();
  try {
    const result = await runPreview(
      site,
      head,
      slug,
      undefined,
      checks.map(({ question, scope }) => ({ question, scope })),
    );
    if (
      result.status !== 'observed' ||
      !Array.isArray(result.views) ||
      result.views.length !== 4 ||
      !Array.isArray(result.answers) ||
      result.answers.length !== checks.length
    )
      throw new SiteError('Browser verification unavailable. Check the preview worker and revision.', 503);
    const screens = [360, 768, 1280, 1440].map((width, i) => {
      const v = result.views[i];
      if (
        v?.width !== width ||
        v.height !== [800, 1024, 720, 900][i] ||
        typeof v.overflow !== 'boolean' ||
        typeof v.jpeg !== 'string' ||
        v.jpeg.length > 1000000 ||
        !/^\/9j\/[a-zA-Z0-9+/]+=*$/.test(v.jpeg)
      )
        throw new SiteError('Invalid screenshot', 502);
      return { width, overflow: v.overflow, jpeg: Buffer.from(v.jpeg, 'base64') };
    });
    const answers = checks.map((c, i) => {
      const actual = result.answers[i];
      if (typeof actual !== 'string' || actual.length > 1600)
        throw new SiteError('Invalid browser observation', 502);
      return { ...c, actual, pass: c.expected.every((e) => actual.includes(e)) };
    });
    await scope.recheck();
    await audit(scope, 'cloud', 'responsive', 'ok', undefined, siteOrigin(slug, true), started);
    return {
      passed: answers.every((c) => c.pass) && screens.every((v) => !v.overflow),
      screens,
      answers,
    };
  } catch (error) {
    await audit(scope, 'cloud', 'responsive', 'failed', undefined, undefined, started);
    throw error;
  }
}
