import { join, resolve } from 'node:path';
import { assertRevision } from './policy';

export function sitesRoot() { return resolve(process.env.DATA_DIR || 'data', 'sites'); }
export function projectDir(id: string) { return join(sitesRoot(), assertRevision(id)); }
export function releaseDir(id: string, revision: string) { return join(projectDir(id), 'revisions', assertRevision(revision)); }
