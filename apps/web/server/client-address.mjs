import { isIP } from 'node:net';

const FORWARDING = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-real-ip',
];

/** An address in one spelling: IPv4 inside IPv6 (::ffff:127.0.0.1) is the IPv4 address. */
function plain(address) {
  return address.toLowerCase().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');
}

const isLoopback = (address) => address === '::1' || /^127\./.test(address);

/**
 * The proxies this web server trusts to say who the caller is, from WEB_TRUSTED_PROXIES: "loopback" and/or
 * comma-separated addresses. Nothing (the default) trusts nobody. Anything else stops the server rather than being
 * guessed at: a mistake here would decide whose address the API records.
 *
 * @param {string | undefined} value
 * @returns {(address: string) => boolean}
 */
export function parseTrustedProxies(value) {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const addresses = new Set();
  let loopback = false;
  for (const entry of entries) {
    if (entry === 'loopback') loopback = true;
    else if (isIP(entry)) addresses.add(plain(entry));
    else throw new Error(`WEB_TRUSTED_PROXIES: "${entry}" is not "loopback" or an IP address.`);
  }
  return (address) => {
    const known = plain(address);
    return (loopback && isLoopback(known)) || addresses.has(known);
  };
}

const nobody = () => false;

/**
 * The address of whoever the API should treat as the caller: the connection's, unless the connection comes from a
 * trusted proxy. Then it is the nearest address in X-Forwarded-For that is not itself a trusted proxy, reading from the
 * right, because that is the end the proxies write: everything to its left was supplied by the caller or by hops that
 * are not trusted. A header that is not an address, or only proxies, is not believed.
 */
function callerOf(request, trusted) {
  const connection = request.socket.remoteAddress;
  if (!connection || !trusted(connection)) return connection;
  const claimed = [request.headers['x-forwarded-for']].flat().join(',').split(',');
  for (const entry of claimed.map((part) => part.trim()).reverse()) {
    if (!entry) continue;
    if (!isIP(entry)) return connection;
    if (!trusted(entry)) return plain(entry);
  }
  return connection;
}

/**
 * The API trusts this machine's own address to say, in X-Forwarded-For, who the caller is (rate limits, audit), and
 * Next keeps whatever a browser sends in that header. So every forwarding header a caller sent is dropped before Next
 * sees the request, and one address is written instead: the connection's, or, behind a trusted proxy on this server,
 * the caller that proxy reports. A caller cannot choose its own address either way.
 *
 * @param {import('node:http').IncomingMessage} request
 * @param {(address: string) => boolean} [trusted]
 */
export function stampClientAddress(request, trusted = nobody) {
  const caller = callerOf(request, trusted);
  for (const name of FORWARDING) delete request.headers[name];
  if (caller) request.headers['x-forwarded-for'] = caller;
}
