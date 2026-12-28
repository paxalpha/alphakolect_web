// CI ONLY (rehearse-monitoring.sh): stands in for the places an alert goes. A webhook and heartbeat on :18099, a mail
// server on :18025, and a web app stand-in on :13000. What arrives is appended to the files in the folder given.
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { join } from 'node:path';
import process from 'node:process';

const folder = process.argv[2];
const keep = (name, text) => appendFileSync(join(folder, name), `${text}\n`);

createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    if (request.url.split('?')[0] === '/hook') keep('webhook.txt', body);
    if (request.url === '/beat') keep('beat.txt', 'beat');
    response.end('ok');
  });
}).listen(18099, '127.0.0.1');

// Not where the real web app is running (rehearse-staging.sh).
if (process.argv[3] !== 'no-web')
  createServer((_request, response) => response.end('ok')).listen(13000, '127.0.0.1');

createTcp((socket) => {
  let pending = '';
  let message = null;
  socket.write('220 rehearsal\r\n');
  socket.on('data', (chunk) => {
    pending += chunk.toString('utf8');
    for (let at = pending.indexOf('\r\n'); at >= 0; at = pending.indexOf('\r\n')) {
      const line = pending.slice(0, at);
      pending = pending.slice(at + 2);
      if (message !== null) {
        if (line === '.') {
          keep('mail.txt', message.join('\n'));
          message = null;
          socket.write('250 kept\r\n');
        } else message.push(line);
      } else if (/^DATA/i.test(line)) {
        message = [];
        socket.write('354 go on\r\n');
      } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    }
  });
  socket.on('error', () => {});
}).listen(18025, '127.0.0.1');
