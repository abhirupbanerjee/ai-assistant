import assert from 'node:assert/strict';
import test from 'node:test';
import { convertForReview, type RenderReceipt } from './provider';
import { LEASE_MS } from './policy';

test('review conversion retries explicit saturation only, with identical bytes and a fenced lease', async t => {
  const old = { enabled: process.env.ARTIFACT_PREVIEW_ENABLED, url: process.env.ARTIFACT_GOTENBERG_URL };
  process.env.ARTIFACT_PREVIEW_ENABLED = 'true';
  process.env.ARTIFACT_GOTENBERG_URL = 'http://gotenberg';
  t.after(() => {
    for (const [k,v] of [['ARTIFACT_PREVIEW_ENABLED', old.enabled], ['ARTIFACT_GOTENBERG_URL', old.url]] as const)
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  const bytes = Buffer.from('same exported bytes');
  let token = '', releases = 0;
  const repo = {
    async acquireReviewConverter(t: string) { token = t; return Date.now() + LEASE_MS; },
    async releaseReviewConverter(t: string) { assert.equal(t, token); releases++; }
  };
  const run = (fetcher: typeof fetch, receipt?: RenderReceipt) =>
    convertForReview(bytes, 'pptx', new AbortController().signal, receipt, repo, fetcher);
  const receipt: RenderReceipt = {submissions: 0, queueMs: 0};
  const pdf = await run(async (_, init) => {
    const file = (init!.body as FormData).get('files') as Blob;
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
    return receipt.submissions === 1 ? new Response('', {status:429}) :
      new Response('%PDF', {headers:{'content-type':'application/pdf'}});
  }, receipt);
  assert.equal(pdf.toString(), '%PDF');
  assert.equal(receipt.submissions, 2);
  assert.equal(releases, 1);
  await assert.rejects(run(async () => new Response('',{status:503, headers:{'retry-after':'60'}})), /RENDERER_BUSY/);
  assert.equal(releases, 2);
  const failed = {submissions:0,queueMs:0};
  await assert.rejects(run(async () => new Response('', {status:500}), failed), /CONVERSION_FAILED/);
  assert.equal(failed.submissions, 1);
  assert.equal(releases, 3);
  await assert.rejects(run(async () => {throw Error('uncertain transmission');}), /CONVERSION_FAILED/);
  assert.equal(releases, 3);
  const controller = new AbortController();
  await assert.rejects(convertForReview(bytes,'pptx',controller.signal,undefined,{
    ...repo, async acquireReviewConverter(t) {controller.abort(); return repo.acquireReviewConverter(t);}
  }, async () => assert.fail('submitted after cancellation')), /REQUEST_CANCELLED/);
  assert.equal(releases, 4);
});
