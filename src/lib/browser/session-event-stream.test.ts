import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionEventStream } from './session-event-stream';

test('forwards keepalives and split events, including a final unterminated record', async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode(': ping\n\ndata: {"type":"sta'));
    controller.enqueue(encoder.encode('te"}\n\ndata: not-json\n\ndata: {"type":"frame"}'));
    controller.close();
  } });
  const response = new Response(sessionEventStream(body, 'test'));
  assert.equal(await response.text(), ': ping\n\ndata: {"type":"state","sessionId":"test"}\n\ndata: {"type":"frame","sessionId":"test"}\n\n');
});

test('disconnect while awaiting a frame cancels the upstream source', { timeout: 2000 }, async () => {
  let notify!: (reason: unknown) => void;
  const cancelled = new Promise<unknown>((resolve) => { notify = resolve; });
  const body = new ReadableStream<Uint8Array>({ cancel: notify });
  const reader = sessionEventStream(body, 'test').getReader();
  const pending = reader.read();
  assert.equal(body.locked, true);
  await reader.cancel('viewer closed');
  assert.equal(await cancelled, 'viewer closed');
  assert.equal((await pending).done, true);
});
