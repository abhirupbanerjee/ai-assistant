import { BINARY_EXTENSIONS, SiteError, type SiteFiles } from './policy';
import { readSiteFile, readSiteManifest } from './store';

export type ReviewView = { width: number; height: number; overflow: boolean; brokenLinks: number; truncated: boolean; jpeg: string };
export type ReviewReport = { views: ReviewView[]; resourceErrors: boolean };

export function reviewReport(result: Record<string, unknown>): ReviewReport {
  const sizes = [[390,844], [768,1024], [1440,900]];
  if (result.status !== 'reviewed' || !Array.isArray(result.views) || result.views.length !== sizes.length ||
      typeof result.resourceErrors !== 'boolean') throw new SiteError('REVIEW_UNAVAILABLE', 503);
  const views = result.views.map((view, i) => {
    const [width, height] = sizes[i];
    if (view?.width !== width || view.height !== height || typeof view.overflow !== 'boolean' ||
        !Number.isSafeInteger(view.brokenLinks) || view.brokenLinks < 0 || view.brokenLinks > 100 ||
        typeof view.truncated !== 'boolean' || typeof view.jpeg !== 'string' || view.jpeg.length > 1000000 ||
        !/^\/9j\/[a-zA-Z0-9+/]+=*$/.test(view.jpeg)) throw new SiteError('INVALID_REVIEW', 502);
    return { width, height, overflow: view.overflow, brokenLinks: view.brokenLinks, truncated: view.truncated, jpeg: view.jpeg };
  });
  return { views, resourceErrors: result.resourceErrors };
}

// Pixel coordinates refer to the selected screenshot, never to a live DOM node.
export function regionNote(revision: string, input: Record<string, unknown>) {
  const { page, content, region } = input;
  if (typeof page !== 'string' || !page.endsWith('.html') || typeof content !== 'string' ||
      !content.trim() || content.length > 3000 || !region || typeof region !== 'object') throw new SiteError('INVALID_ANNOTATION');
  const { x, y, w, h, width, height } = region as Record<string, number>;
  if (![x,y,w,h,width,height].every(Number.isSafeInteger) || x < 0 || y < 0 || w < 1 || h < 1 ||
      width > 16384 || height > 16384 || x + w > width || y + h > height) throw new SiteError('INVALID_REGION');
  return `Change requested on ${page} in ${revision} at (${x}, ${y}), ${w}×${h} of ${width}×${height} pixels.\n${content.trim()}`;
}

// Copy only immutable build inputs. Revalidate the fork like any new revision.
// Never copy preview cookies, visitor records, login accounts or smoke results.
export async function forkSource(id: string, revision: string, page: unknown) {
  const manifest = await readSiteManifest(id, revision);
  if (typeof page !== 'string' || !page.endsWith('.html') || !manifest.files.includes(page)) throw new SiteError('PAGE_NOT_FOUND', 404);
  const files: SiteFiles = {};
  for (const path of manifest.files) {
    const { content } = await readSiteFile(id, revision, path);
    files[path] = BINARY_EXTENSIONS.has(path.slice(path.lastIndexOf('.'))) ? { base64: content.toString('base64') } : content.toString('utf8');
  }
  return { files, login: manifest.login, collections: manifest.collections };
}
