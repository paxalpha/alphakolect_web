const FORWARDING = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-real-ip',
];

/**
 * The API trusts this machine's own address to say, in X-Forwarded-For, who the caller is (rate limits, audit), and
 * Next keeps whatever a browser sends in that header. So every forwarding header a caller sent is dropped before Next
 * sees the request, and the address of the connection is written instead. The web app is therefore the first hop: a
 * proxy put in front of it would be recorded as every caller's address.
 *
 * @param {import('node:http').IncomingMessage} request
 */
export function stampClientAddress(request) {
  for (const name of FORWARDING) delete request.headers[name];
  const address = request.socket.remoteAddress;
  if (address) request.headers['x-forwarded-for'] = address;
}
