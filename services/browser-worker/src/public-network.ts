import { BlockList, isIPv4 } from 'node:net';

const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12',
  '192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15',
  '198.51.100.0/24','203.0.113.0/24','224.0.0.0/4','240.0.0.0/4','168.63.129.16/32',
]) {
  const [ip,bits] = cidr.split('/');
  blocked.addSubnet(ip,Number(bits));
}
export function publicAddress(ip:string) {
  return isIPv4(ip) && !blocked.check(ip);
}

export function publicHost(host: string) {
  return host.length <= 253 && !/\.(local|internal|localhost|lan|home|localdomain|onion|arpa|intranet)$/.test(host) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);
}
