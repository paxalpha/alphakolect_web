// https://localhost:3443 in front of the web app, with a throwaway certificate made by the CI job. WebKit keeps a
// Secure cookie only over https, so without this nobody can sign in there.
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';

const [keyFile, certFile] = process.argv.slice(2);

createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
  const onward = request(
    { host: '127.0.0.1', port: 3000, method: req.method, path: req.url, headers: req.headers },
    (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    },
  );
  onward.on('error', () => res.destroy());
  req.pipe(onward);
}).listen(3443);
