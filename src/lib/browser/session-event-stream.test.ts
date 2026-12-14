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

test('revocation drops the next frame and cancels the worker stream', { timeout:2000 }, async () => {
  let active = true;
  let source!: ReadableStreamDefaultController<Uint8Array>;
  let stopped!: () => void;
  const cancelled = new Promise<void>(resolve => { stopped = resolve; });
  const body = new ReadableStream<Uint8Array>({start(c) {source=c;}, cancel:stopped});
  const reader = sessionEventStream(body,'demo',async () => active).getReader();
  const send = (value:string) => source.enqueue(new TextEncoder().encode(value));
  send('data: {"type":"state"}\n\n');
  assert.match(new TextDecoder().decode((await reader.read()).value),/state/);
  send('data: {"type":"frame",');
  active = false;
  send('"dataUrl":"private"}\n\n');
  const terminal = new TextDecoder().decode((await reader.read()).value);
  assert.match(terminal, /"state":"terminated"/);
  assert.doesNotMatch(terminal, /private|dataUrl/);
  assert.equal((await reader.read()).done,true);
  await cancelled;
});

test('revoked streams cannot flush a trailing frame', async () => {
  const body = new Response('data: {"type":"frame"}').body!;
  const result = await new Response(sessionEventStream(body,'demo',async () => false)).text();
  assert.match(result, /"state":"terminated"/);
  assert.doesNotMatch(result, /frame/);
});
