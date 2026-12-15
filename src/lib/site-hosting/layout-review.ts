import type { SiteProject } from '../db/compat/site-projects';
import { BINARY_EXTENSIONS, CONTENT_TYPES, SiteError, TEXT_SOURCE_EXTENSIONS, type SiteFiles } from './policy';
import { forkSource } from './review';
import { readSiteFile, readSiteManifest } from './store';

export type LayoutSnapshot = { revision: string; pages: string[]; path: string; html: string; styles: Record<string, string>; assets: Record<string, string> };

function retained(project: SiteProject, revision: string) {
  if (revision !== project.live_revision && revision !== project.draft_revision &&
      !Object.hasOwn(JSON.parse(project.revision_inventory), revision)) throw new SiteError('REVISION_MISMATCH', 409);
}

// Only static layout inputs. No JS files, collection seeds, visitor data or preview credentials.
export async function layoutSnapshot(project: SiteProject, revision: string, path: string): Promise<LayoutSnapshot> {
  retained(project, revision);
  const { files } = await readSiteManifest(project.id, revision);
  const pages = files.filter(name => name.endsWith('.html'));
  if (!pages.includes(path)) throw new SiteError('PAGE_NOT_FOUND', 404);
  const styles: Record<string, string> = {}, assets: Record<string, string> = {};
  for (const name of files) {
    const extension = name.slice(name.lastIndexOf('.'));
    if (extension !== '.css' && !BINARY_EXTENSIONS.has(extension)) continue;
    const { content } = await readSiteFile(project.id, revision, name);
    if (extension === '.css') styles[name] = content.toString();
    else assets[name] = 'data:' + CONTENT_TYPES[extension] + ';base64,' + content.toString('base64');
  }
  const html = (await readSiteFile(project.id, revision, path)).content.toString();
  return { revision, pages, path, html, styles, assets };
}

export async function sourceExcerpt(project: SiteProject, revision: string, path: string, offset: unknown) {
  retained(project, revision);
  if (!TEXT_SOURCE_EXTENSIONS.test(path) || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
    throw new SiteError('INVALID_SOURCE_REQUEST');
  const { files } = await readSiteManifest(project.id, revision);
  if (!files.includes(path)) throw new SiteError('PAGE_NOT_FOUND', 404);
  const source = (await readSiteFile(project.id, revision, path)).content.toString();
  return { revision, path, files, offset, source: source.slice(offset, offset + 12000),
    nextOffset: offset + 12000 < source.length ? offset + 12000 : null };
}

// File-only edits must preserve the data policy, assets and unrelated pages.
// A retained comparison revision is never allowed to silently replace a newer draft.
export async function applyFileEdit(project: SiteProject, revision: string, changes: unknown) {
  if (revision !== (project.stage==='maintain'?project.live_revision:project.draft_revision ?? project.live_revision)) throw new SiteError('REVISION_MISMATCH', 409);
  const patch = changes as { files?: SiteFiles };
  if (!patch || typeof patch !== 'object' || Object.keys(patch).some(key => key !== 'files') ||
      !patch.files || typeof patch.files !== 'object' || Array.isArray(patch.files) || !Object.keys(patch.files).length)
    throw new SiteError('FILE_CHANGES_REQUIRED');
  const source = await forkSource(project.id, revision, 'index.html');
  return { ...source, files: { ...source.files, ...patch.files } };
}
