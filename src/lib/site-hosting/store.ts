import { mkdir, writeFile, readFile, rename, rm, readdir, stat, open } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectDir, releaseDir } from './paths';
import { BINARY_EXTENSIONS, CONTENT_TYPES, safeFilePath, SiteError, validateBuild, LIMITS, type SiteManifest } from './policy';

export async function saveSiteBuild(id: string, input: unknown) {
  const { files, manifest } = validateBuild(input);
  const existing = await readdir(join(projectDir(id), 'revisions')).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return []; throw e; });
  if (existing.length >= LIMITS.revisions) throw new SiteError('REVISION_QUOTA_EXCEEDED_CLEANUP_REQUIRED', 409);
  const revision = randomUUID();
  const target = releaseDir(id, revision);
  const staging = `${target}.tmp`;
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    for (const [path, content] of Object.entries(files)) {
      const destination = join(staging, 'files', path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      if (BINARY_EXTENSIONS.has(path.slice(path.lastIndexOf('.')))) await writeFile(destination, Buffer.from((content as { base64: string }).base64, 'base64'), { flag: 'wx', mode: 0o600 });
      else await writeFile(destination, content as string, { flag: 'wx', mode: 0o600 });
    }
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
    await rename(staging, target);
    return { revision, manifest };
  } catch (e) { await rm(staging, { recursive: true, force: true }); throw e; }
}
export async function readSiteManifest(id: string, revision: string): Promise<SiteManifest> {
  return JSON.parse(await readFile(join(releaseDir(id, revision), 'manifest.json'), 'utf8'));
}
export async function readSiteFile(id: string, revision: string, requestedPath: string) {
  const manifest = await readSiteManifest(id, revision);
  let path = requestedPath === '/' ? 'index.html' : requestedPath.replace(/^\//, '');
  if (!path.includes('.') && !path.endsWith('/')) path += '.html';
  if (path.endsWith('/')) path += 'index.html';
  safeFilePath(path);
  if (!manifest.files.includes(path)) throw new SiteError('PAGE_NOT_FOUND', 404);
  const content = await readFile(join(releaseDir(id, revision), 'files', path));
  return { path, content, contentType: `${CONTENT_TYPES[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream'}${path.endsWith('.html') || path.endsWith('.css') || path.endsWith('.js') || path.endsWith('.json') || path.endsWith('.txt') ? '; charset=utf-8' : ''}` };
}
export async function removeSiteFiles(id: string) {
  const dir = projectDir(id);
  await rm(dir, { recursive: true, force: true });
  // Persist removal of the directory entry before giving up the reservation.
  // A project deleted before its first build may never have had a sites root.
  const parent = await open(dirname(dir), 'r').catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (parent) try { await parent.sync(); } finally { await parent.close(); }
}
/** Removes one revision directory; reports whether it existed so repeated
 * cleanup counts real removals and an interrupted retry stays idempotent. */
export async function removeSiteRevision(id: string, revision: string): Promise<boolean> {
  const dir = releaseDir(id, revision);
  const present = await stat(dir).then(() => true, (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return false; throw e; });
  await rm(dir, { recursive: true, force: true });
  return present;
}

// Atomically witness the entire batch before the first unlink. A retry can
// finish an interrupted cleanup without excusing unrelated missing builds.
export async function witnessSiteCleanupBatch(id: string, revisions: string[]) {
  const receipt = join(projectDir(id), '.cleanup-revision');
  const previous = await readFile(receipt, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return '';
  });
  const seen = new Set(previous.split('\n'));
  const witnessed: string[] = [];
  for (const revision of revisions) {
    const present = await stat(releaseDir(id, revision)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (present?.isDirectory() || seen.has(revision)) witnessed.push(revision);
  }
  if (witnessed.length) {
    await writeFile(receipt + '.tmp', witnessed.join('\n'), { mode: 0o600 });
    await rename(receipt + '.tmp', receipt);
  }
  return witnessed;
}
/** Byte count for the whole project directory, for owner disk-usage reporting. Never follows symlinks. */
export async function siteDiskUsage(id: string): Promise<number> {
  let total = 0;
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return []; throw e; })) {
      const child = join(dir, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) total += (await stat(child)).size;
    }
  };
  await walk(projectDir(id));
  return total;
}
/** Paths of every file (relative, forward-slash) in a revision — used by the zip export. */
export async function listRevisionFiles(id: string, revision: string): Promise<Array<{ path: string; absolute: string }>> {
  const root = join(releaseDir(id, revision), 'files');
  const out: Array<{ path: string; absolute: string }> = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) { const rel = relative(root, child); safeFilePath(rel); out.push({ path: rel.split('\\').join('/'), absolute: child }); }
    }
  };
  await walk(root);
  return out;
}
