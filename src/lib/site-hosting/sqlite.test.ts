import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { initializeSiteDatabase, readSiteRecords, writeSiteRecord, deleteSiteRecord, provisionSiteUser, loginSiteUser, siteSession, logoutSiteUser } from '../db/compat/site-runtime';
import { saveSiteBuild } from './store';

test('SQLite isolates sites, previews, private users, sessions and additive seeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'site-sqlite-test-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = root;
  try {
    const id = randomUUID(), other = randomUUID();
    const build = await saveSiteBuild(id, { login: true, files: { 'index.html': 'hello' }, collections: [{ name: 'quotes', access: 'public-read', seed: [{ text: 'Be kind' }] }, { name: 'notes', access: 'private', seed: [] }] });
    initializeSiteDatabase(id, build.manifest);
    initializeSiteDatabase(id, build.manifest, build.revision);
    initializeSiteDatabase(other, { ...build.manifest, collections: [] });
    initializeSiteDatabase(id, build.manifest); // idempotent seeds
    assert.equal(readSiteRecords(id, 'quotes', '').length, 1);
    assert.equal(readSiteRecords(other, 'quotes', '').length, 0);
    const { id: record } = writeSiteRecord(id, 'notes', 'user-one', { note: 'private' });
    assert.equal(readSiteRecords(id, 'notes', 'user-one').length, 1);
    assert.equal(readSiteRecords(id, 'notes', 'user-two').length, 0);
    assert.throws(() => writeSiteRecord(id, 'notes', 'user-two', { note: 'stolen' }, record), /RECORD_NOT_FOUND/);
    // Deletes: owners remove their own records; other users' records are
    // invisible, and unknown collections/ids simply delete zero rows.
    assert.throws(() => deleteSiteRecord(id, 'notes', 'user-two', record), /RECORD_NOT_FOUND/);
    assert.throws(() => deleteSiteRecord(id, 'missing', 'user-one', 'some-id'), /RECORD_NOT_FOUND/);
    assert.throws(() => deleteSiteRecord(id, 'notes', 'user-one', 'not a valid id!'), /INVALID_RECORD_ID/);
    deleteSiteRecord(id, 'notes', 'user-one', record);
    assert.equal(readSiteRecords(id, 'notes', 'user-one').length, 0);
    writeSiteRecord(id, 'notes', '__preview__', { note: 'preview only' }, undefined, build.revision);
    assert.equal(readSiteRecords(id, 'notes', '__preview__').length, 0);
    assert.equal(readSiteRecords(id, 'notes', '__preview__', build.revision).length, 1);
    await provisionSiteUser(id, 'visitor', 'valid-password-1234');
    await assert.rejects(loginSiteUser(id, 'visitor', 'wrong'), /INVALID_SITE_CREDENTIALS/);
    const token = await loginSiteUser(id, 'visitor', 'valid-password-1234');
    assert.ok(siteSession(id, token));
    assert.equal(siteSession(other, token), null);
    logoutSiteUser(id, token);
    assert.equal(siteSession(id, token), null);
    const beforeReset = await loginSiteUser(id, 'visitor', 'valid-password-1234');
    await provisionSiteUser(id, 'visitor', 'new-password-12345');
    assert.equal(siteSession(id, beforeReset), null);
    // Throttle: a successful login clears failed attempts, so the limit is
    // never a permanent lockout, and the window slides per fresh failure.
    for (let i = 0; i < 4; i++) await assert.rejects(loginSiteUser(id, 'visitor', 'wrong'), /INVALID_SITE_CREDENTIALS/);
    const recovered = await loginSiteUser(id, 'visitor', 'new-password-12345');
    assert.ok(siteSession(id, recovered));
    logoutSiteUser(id, recovered);
    for (let i = 0; i < 5; i++) await assert.rejects(loginSiteUser(id, 'unknown', 'incorrect'), /INVALID_SITE_CREDENTIALS/);
    await assert.rejects(loginSiteUser(id, 'unknown', 'incorrect'), /SITE_LOGIN_RATE_LIMITED/);
    // Login and preview users live in separate databases per revision.
    await provisionSiteUser(id, 'preview-visitor', 'preview-pass-1234', build.revision);
    const previewToken = await loginSiteUser(id, 'preview-visitor', 'preview-pass-1234', build.revision);
    assert.ok(siteSession(id, previewToken, build.revision));
    assert.equal(siteSession(id, previewToken), null, 'preview sessions are invisible to the live DB');
    await assert.rejects(loginSiteUser(id, 'preview-visitor', 'preview-pass-1234'), /INVALID_SITE_CREDENTIALS/);
    logoutSiteUser(id, previewToken, build.revision);
    assert.equal(siteSession(id, previewToken, build.revision), null);
  } finally { if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous; await rm(root, { recursive: true, force: true }); }
});
