// Fixed publisher URL only. The CDN never sees the monitored hostname or URL.
const source = 'https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/tif.mini-onlydomains.txt';
const hour = 3_600_000;

export function parseThreats(text: string) {
  const count = Number(/^# Number of entries: (\d+)\s*$/m.exec(text)?.[1]);
  if (!(count >= 1000 && count <= 500000)) throw Error('Unexpected threat feed size');
  const entries = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    if (line.length > 253 || !/^(?:[a-z0-9_-]+\.)+[a-z0-9-]+$/i.test(line))
      throw Error('Unexpected threat feed format');
    entries.add(line.toLowerCase());
  }
  if (entries.size !== count) throw Error('Incomplete threat feed');
  return entries;
}

async function downloadThreats() {
  const response = await fetch(source, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000),
  });
  if (response.status !== 200 || !response.body) throw Error('Threat feed unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16_000_000) throw Error('Oversized threat feed');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return parseThreats(Buffer.concat(chunks).toString('utf8'));
}

// Refresh on use. Coalesce concurrent requests and keep the previous complete
// snapshot for up to a day if the publisher cannot be reached.
export function threatChecker(load = downloadThreats, now = Date.now) {
  let domains: Set<string> | undefined;
  let refreshAt = 0, expiresAt = 0;
  let pending: Promise<void> | undefined;
  return async (host: string) => {
    if (now() >= refreshAt) {
      pending ??= load().then(snapshot => {
        domains = snapshot;
        refreshAt = now() + 8 * hour;
        expiresAt = now() + 24 * hour;
      }).catch(() => {
        refreshAt = now() + 5 * 60000;
        console.warn('Public browser threat list refresh failed. Retrying on use in five minutes.');
      }).finally(() => { pending = undefined; });
      await pending;
    }
    if (!domains || now() >= expiresAt) return 'feed' as const;
    for (let name = host; name.includes('.'); name = name.slice(name.indexOf('.') + 1))
      if (domains.has(name)) return 'threat' as const;
    return undefined;
  };
}

export const checkThreat = threatChecker();
