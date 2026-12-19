import { createHash } from 'node:crypto';
import { ReviewError } from './review';

type File = { path: string; content: string };
type PackageJob = {
  name: string;
  repo: number;
  step: 'handover';
  head?: string;
  previewOnly?: boolean;
  files: File[];
  digest: string;
  branch: string;
};
type Request = (path: string, method?: 'POST' | 'PATCH' | 'PUT', body?: object) => Promise<unknown>;
type Repo = {
  id: number;
  private: boolean;
  full_name: string;
  default_branch: string;
  permissions?: { push: boolean };
};
const sha = (s: string) => /^[a-f0-9]{40}$/.test(s);
const fail = (): never => {
  throw new ReviewError(409);
};
export function allowedCreator(name: string) {
  const owner = name.split('/')[0];
  return !!owner && process.env.DEV_GITHUB_CREATE_OWNERS?.split(',').some((s) => s.trim() === owner);
}
export async function handover(job: PackageJob, send: Request) {
  const { name, repo, files, digest, branch } = job;
  if (
    !/^[a-z0-9-]+\/[\w-][\w.-]{0,95}$/i.test(name) ||
    !/^project-[a-f0-9]{20}$/.test(branch) ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > 100
  )
    fail();
  const expected = new Map<string, string>();
  for (const f of files) {
    if (
      !/^(?:README\.md|manifest\.json|(?:docs|site|originals)\/[\w./ -]{1,240})$/.test(f.path) ||
      f.path.split('/').some((p) => !p || p.startsWith('.') || /[. ]$/.test(p)) ||
      expected.has(f.path)
    )
      fail();
    const bytes = Buffer.from(f.content, 'base64');
    if (bytes.toString('base64') !== f.content) fail();
    if (f.path === 'manifest.json' && createHash('sha256').update(bytes).digest('hex') !== digest) fail();
    expected.set(
      f.path,
      createHash('sha1')
        .update('blob ' + bytes.length + '\0')
        .update(bytes)
        .digest('hex'),
    );
  }
  if (!expected.has('manifest.json')) fail();
  const root = '/repos/' + name;
  let info: Repo;
  if (repo === 0) {
    if (!allowedCreator(name) || ((await send('/user')) as { login: string }).login !== name.split('/')[0])
      throw new ReviewError(403);
    if (job.previewOnly) return { changes: files.map((f) => ({ path: f.path, change: 'add' })) };
    // A failed create is never followed by a lookup or adoption of a same-name repository.
    info = (await send('/user/repos', 'POST', {
      name: name.split('/')[1],
      private: true,
      auto_init: true,
    })) as Repo;
  } else {
    if (!process.env.DEV_GITHUB_REPOSITORIES?.split(',').some((id) => id.trim() === String(repo)))
      throw new ReviewError(403);
    info = (await send(root)) as Repo;
  }
  const base = info.default_branch;
  if (
    !Number.isSafeInteger(info.id) ||
    info.id <= 0 ||
    !info.private ||
    info.full_name !== name ||
    !info.permissions?.push ||
    (repo && info.id !== repo) ||
    !/^[\w-][\w.-]{0,99}$/.test(base)
  )
    throw new ReviewError(403);
  const latest = async () =>
    ((await send(root + '/git/ref/heads/' + base)) as { object: { sha: string } }).object.sha;
  const head = await latest();
  if (!sha(head) || (repo !== 0 && head !== job.head)) fail();
  const parent = (await send(root + '/git/commits/' + head)) as { tree: { sha: string } };
  if (!sha(parent.tree.sha)) fail();
  if (job.previewOnly) {
    const previous = (await send(root + '/git/trees/' + parent.tree.sha + '?recursive=1')) as {
      truncated: boolean;
      tree: { path: string; sha: string }[];
    };
    if (previous.truncated) fail();
    return {
      changes: files.map((f) => {
        const prior = previous.tree.find((item) => item.path === f.path);
        return {
          path: f.path,
          change: !prior ? 'add' : prior.sha === expected.get(f.path) ? 'unchanged' : 'update',
          before: prior?.sha,
        };
      }),
    };
  }
  const tree = [];
  for (const f of files) {
    const data = Buffer.from(f.content, 'base64');
    if (data.equals(Buffer.from(data.toString())) && !data.includes(0)) {
      tree.push({ path: f.path, mode: '100644', type: 'blob', content: data.toString() });
    } else {
      const blob = (await send(root + '/git/blobs', 'POST', { content: f.content, encoding: 'base64' })) as {
        sha: string;
      };
      if (blob.sha !== expected.get(f.path)) fail();
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
  }
  const created = (await send(root + '/git/trees', 'POST', { base_tree: parent.tree.sha, tree })) as {
    sha: string;
  };
  if (!sha(created.sha)) fail();
  const actual = (await send(root + '/git/trees/' + created.sha + '?recursive=1')) as {
    truncated: boolean;
    tree: { path: string; sha: string }[];
  };
  if (
    actual.truncated ||
    [...expected].some(([path, id]) => !actual.tree.some((f) => f.path === path && f.sha === id))
  )
    fail();
  const commit = (await send(root + '/git/commits', 'POST', {
    message: 'Project handover ' + digest.slice(0, 12),
    tree: created.sha,
    parents: [head],
  })) as { sha: string };
  if (!sha(commit.sha) || (await latest()) !== head) fail();
  const ref = repo
    ? await send(root + '/git/refs', 'POST', { ref: 'refs/heads/' + branch, sha: commit.sha })
    : await send(root + '/git/refs/heads/' + base, 'PATCH', { sha: commit.sha, force: false });
  if ((ref as { object: { sha: string } }).object.sha !== commit.sha) fail();
  const pull = repo
    ? (
        (await send(root + '/pulls', 'POST', {
          head: branch,
          base,
          title: 'Project handover ' + digest.slice(0, 12),
        })) as { number: number }
      ).number
    : undefined;
  if (repo && !Number.isSafeInteger(pull)) fail();
  return { repo: info.id, branch: repo ? branch : base, commit: commit.sha, pull };
}
