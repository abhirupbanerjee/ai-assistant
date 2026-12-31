import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { publicAddress, publicHost } from './public-network';
import { checkThreat } from './champ-threats';

export type PublicPolicy = { blockedHosts: string[]; threatFeed: boolean };

export function parsePublicPolicy(input: unknown): PublicPolicy | undefined {
  if (!input || typeof input !== 'object') return;
  const { blockedHosts, threatFeed } = input as Record<string, unknown>;
  if (typeof threatFeed !== 'boolean' || !Array.isArray(blockedHosts) ||
      !blockedHosts.every(h => typeof h === 'string' && h.length <= 253 && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) ||
      blockedHosts.join(', ').length > 8192) return;
  return { blockedHosts, threatFeed };
}

export function allowedHost(host: string, policy: PublicPolicy) {
  return publicHost(host) && !policy.blockedHosts.some(d => host === d || host.endsWith('.' + d));
}

// Chromium can follow redirects without another Playwright route callback.
// Check every new TLS tunnel independently and connect to the exact validated
// address. Chromium retains the hostname and does its own certificate checks.
export async function publicProxy(policy: PublicPolicy) {
  const sockets = new Set<Socket>();
  const server = createServer({maxHeaderSize:8192, headersTimeout:10000}, (_req, res) => {
    res.writeHead(403, {Connection:'close'}).end();
  });
  server.maxConnections = 96;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    socket.setTimeout(15000, () => socket.destroy());
  });
  server.on('connect', async (request, client, head) => {
    const host = /^([a-z0-9.-]+):443$/.exec(request.url ?? '')?.[1];
    if (!host || !allowedHost(host, policy)) return client.destroy();
    try {
      if (policy.threatFeed && await checkThreat(host)) return client.destroy();
      const { address } = await lookup(host, {family:4});
      if (client.destroyed || !publicAddress(address)) return client.destroy();
      const upstream = connect({host:address, port:443, family:4});
      client.once('close', () => upstream.destroy());
      upstream.once('error', () => client.destroy());
      upstream.once('close', () => client.destroy());
      upstream.once('connect', () => {
        if (client.destroyed) return upstream.destroy();
        request.socket.setTimeout(90000);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    } catch { client.destroy(); }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Public web proxy unavailable');
  return {
    proxy: {server:'http://127.0.0.1:' + address.port, bypass:'<-loopback>'},
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
