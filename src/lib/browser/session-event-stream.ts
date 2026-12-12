/** Proxy worker SSE records. The pipe owns the upstream reader and propagates
 * downstream cancellation through it, including while a read is pending. */
export function sessionEventStream(body: ReadableStream<Uint8Array>, sessionId: string) {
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

  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const records = buffer.split('\n\n');
      buffer = records.pop() ?? '';
      for (const record of records) emit(record, controller);
    },
    flush(controller) {
      emit(buffer + decoder.decode(), controller);
    },
  }));
}
