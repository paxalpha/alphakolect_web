// The web server: the built Next app, with one addition made before Next sees a request (client-address.mjs).
// It listens on this machine only, as the one-machine pilot requires.
import { createServer } from 'node:http';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { stampClientAddress } from './client-address.mjs';

const hostname = '127.0.0.1';
const port = 3000;

process.env.NODE_ENV = 'production';
const { default: next } = await import('next');

const server = createServer();
// Registered before Next can add its own listener. The app uses no upgraded connections.
server.on('upgrade', (request, socket) => {
  stampClientAddress(request);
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
  stampClientAddress(request);
  void handle(request, response);
});
server.listen(port, hostname, () => process.stdout.write(`web listening on http://${hostname}:${port}\n`));
