/** Proxy worker SSE records. The pipe owns the upstream reader and propagates
 * downstream cancellation through it, including while a read is pending. */
export function sessionEventStream(body: ReadableStream<Uint8Array>, sessionId: string,
  authorize?: () => Promise<boolean>) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';

  function emit(record: string, controller: TransformStreamDefaultController<Uint8Array>) {
    const line = record.trim();
    if (line.startsWith(':')) {
      controller.enqueue(encoder.encode(`${line}\n\n`));
    } else if (line.startsWith('data:')) {
      let event;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        return; // skip malformed worker events
      }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...event, sessionId })}\n\n`));
    }
  }

  function revoke(controller: TransformStreamDefaultController<Uint8Array>) {
    // A plain EOF makes EventSource reconnect and leaves the previous screenshot on screen.
    // The existing terminal state clears the viewer and stops reconnection.
    emit('data: {"type":"state","state":"terminated","url":"","title":"","checkpoint":null}', controller);
    controller.terminate();
  }

  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const records = buffer.split('\n\n');
      buffer = records.pop() ?? '';
      // A JPEG may span many chunks. Recheck once just before forwarding complete events.
      if (records.length && authorize && !(await authorize())) return revoke(controller);
      for (const record of records) emit(record, controller);
    },
    async flush(controller) {
      if (buffer && authorize && !(await authorize())) return revoke(controller);
      emit(buffer + decoder.decode(), controller);
    },
  }));
}
