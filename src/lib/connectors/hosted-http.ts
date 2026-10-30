import { HostedConnectorError } from './hosted-policy';

/** Bound before buffering/parsing, including chunked bodies without Content-Length. */
export async function readHostedBody(body: ReadableStream<Uint8Array> | null, maxBytes: number) {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new HostedConnectorError('BODY_TOO_LARGE', 413);
      }
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { reader.releaseLock(); }
}
