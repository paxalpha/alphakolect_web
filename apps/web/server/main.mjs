// The web server: the built Next app, with one addition made before Next sees a request (client-address.mjs).
// It listens on this machine only, as the one-machine pilot requires. Two settings, both optional:
//   WEB_PORT             the port on 127.0.0.1, 3000 unless set (a server where 3000 is taken)
//   WEB_TRUSTED_PROXIES  "loopback" and/or addresses of a reverse proxy on this server whose X-Forwarded-For is
//                        believed; unset, nobody is trusted and the caller is the connection (client-address.mjs)
import { createServer } from 'node:http';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseTrustedProxies, stampClientAddress } from './client-address.mjs';

const hostname = '127.0.0.1';
const configured = process.env.WEB_PORT ?? '3000';
if (!/^[1-9]\d{3,4}$/.test(configured) || Number(configured) > 65535) {
  process.stderr.write(['WEB_PORT must be a port number from 1000 to 65535.', ''].join('\n'));
  process.exit(1);
}
const port = Number(configured);
let trusted;
try {
  trusted = parseTrustedProxies(process.env.WEB_TRUSTED_PROXIES);
} catch (error) {
  process.stderr.write([error.message, ''].join('\n'));
  process.exit(1);
}

process.env.NODE_ENV = 'production';
const { default: next } = await import('next');

const server = createServer();
// Registered before Next can add its own listener. The app uses no upgraded connections.
server.on('upgrade', (request, socket) => {
  stampClientAddress(request, trusted);
  socket.destroy();
});

const app = next({
  dev: false,
  dir: fileURLToPath(new URL('..', import.meta.url)),
  hostname,
  port,
  httpServer: server,
});
await app.prepare();
const handle = app.getRequestHandler();

server.on('request', (request, response) => {
  stampClientAddress(request, trusted);
  void handle(request, response);
});
server.listen(port, hostname, () => process.stdout.write(`web listening on http://${hostname}:${port}\n`));
