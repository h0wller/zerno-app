import { isIP } from 'node:net';

// Express supplies req.ip according to the explicitly configured trust proxy policy.
// IPv6 privacy addresses within a /64 must share the same admission budget.
export function clientNetwork(req) {
  let ip = String(req?.ip || req?.socket?.remoteAddress || 'local').toLowerCase().split('%')[0];
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7);
  if (isIP(ip) !== 6) return ip;
  const normalized = new URL('http://[' + ip + ']/').hostname.slice(1,-1);
  if (normalized.startsWith('::ffff:')) {
    const parts = normalized.slice(7).split(':');
    if (parts.length === 2) {
      const high = Number.parseInt(parts[0],16), low = Number.parseInt(parts[1],16);
      return [high >> 8, high & 255, low >> 8, low & 255].join('.');
    }
  }
  const [left,right] = normalized.split('::');
  const before = left ? left.split(':') : [];
  const after = right ? right.split(':') : [];
  const groups = right === undefined ? before : [...before, ...Array(8-before.length-after.length).fill('0'), ...after];
  return groups.slice(0,4).map(group=>Number.parseInt(group,16).toString(16)).join(':') + '::/64';
}
