import test from 'node:test';
import assert from 'node:assert/strict';
import { imageDetails, storedImageDetails, mergeImages } from './metadata';
import type { ThreadOutputItem } from '@/types';

test('image metadata restores format and verified status without exposing prompts or diagnostics', () => {
  const meta = {
    format: 'svg',
    width: 580,
    height: 320,
    provider: 'gemini',
    model: 'sample',
    review: { passed: true, verified: 'render' },
    view: 'app',
    prompt: 'SECRET',
    diagnostics: { textChecked: true, other: 'SECRET' },
    thumbnailFilename: 'thumbnail.webp',
  };
  const stored = storedImageDetails('sample.svg', JSON.stringify(meta));
  assert.equal(stored.reviewStatus, 'Verified');
  assert.equal(stored.textChecked, true);
  assert.equal(imageDetails(meta, { passed: true }).reviewStatus, 'Draft');
  assert.doesNotMatch(JSON.stringify(stored), /SECRET/);
  assert.equal(storedImageDetails('photo.jpg', 'bad JSON').format, 'jpeg');
  assert.equal(storedImageDetails('file.svg', null).format, 'svg');
});

test('Files merges UUID, DB and stream references only for the same URL and retains expiry', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const url = '/api/documents/1/download';
  const record = {
    fileType: 'image',
    id: 1,
    filename: id + '.svg',
    downloadUrl: url,
    expiresAt: 'expiry',
    image: storedImageDetails(id + '.svg', '{"width":480,"height":240,"thumbnailFilename":"t.webp"}'),
  } as ThreadOutputItem;
  const image = { id: '1', url, width: 0, height: 0, alt: 'Preview', expiresAt: null };
  const entries = mergeImages(
    [record],
    [image],
    [
      { ...image, id, model: 'latest' },
      { ...image, url: '/api/workspace-documents/1/download' },
    ],
  );
  assert.equal(entries.length, 2);
  assert.equal(entries[0].id, id);
  assert.equal(entries[0].format, 'svg');
  assert.equal(entries[0].width, 480);
  assert.equal(entries[0].thumbnailUrl, url + '?thumbnail=true');
  assert.equal(entries[0].expiresAt, 'expiry');
  assert.equal(entries[0].model, 'latest');
});
