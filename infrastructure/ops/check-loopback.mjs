// Checks that the pilot is reachable only from this machine (docs/mvp/OPERATIONS_RUNBOOK.md, G3).
//
//   node infrastructure/ops/check-loopback.mjs                  # compose ports, then what is listening now
//   node infrastructure/ops/check-loopback.mjs --require 4000   # and fail if a listed port is not listening
//   node infrastructure/ops/check-loopback.mjs --no-compose --ports 4000
//
// It reads the compose file's published ports, the system's listening sockets, and tries to connect to each port on
// every other address of this machine. Any of those that answers is a failure. It does not test a firewall or a router.
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import process from 'node:process';
import { OperationError, compose, options, run, say } from './lib.mjs';

const DEFAULT_PORTS = [3000, 4000, 5436, 1025, 8025];
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|\[::1\]|::1)$/;

function composePorts() {
  const config = JSON.parse(compose(['config', '--format', 'json']));
  const bad = [];
  for (const [name, service] of Object.entries(config.services)) {
    if (service.network_mode === 'host') bad.push(`${name} uses the host network`);
    for (const port of service.ports ?? []) {
      if (!LOOPBACK.test(port.host_ip ?? ''))
        bad.push(`${name} publishes ${port.published} on ${port.host_ip || 'every address'}`);
    }
  }
  if (bad.length > 0) throw new OperationError(`the compose file exposes ports:\n${bad.join('\n')}`);
  say('compose: every published port is bound to loopback');
}

/** [address, port] of every listening TCP socket. */
function listening() {
  const windows = process.platform === 'win32';
  const result = windows
    ? spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' })
    : spawnSync('ss', ['-ltnH'], { encoding: 'utf8' });
  const six = windows ? spawnSync('netstat', ['-ano', '-p', 'TCPv6'], { encoding: 'utf8' }) : undefined;
  if (result.status !== 0) throw new OperationError('the listening sockets could not be read');
  const rows = `${result.stdout}\n${six?.stdout ?? ''}`.split('\n').map((line) => line.trim().split(/\s+/));
  const found = [];
  for (const row of rows) {
    // A listening socket on Windows has no remote end; the word for its state follows the system's language.
    const local = windows ? (/^(0\.0\.0\.0:0|\[::\]:0)$/.test(row[2] ?? '') ? row[1] : undefined) : row[3];
    const match = /^(.*):(\d+)$/.exec(local ?? '');
    if (match) found.push([match[1], Number(match[2])]);
  }
  return found;
}

const reachable = (host, port) =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 2000 });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });

run(async () => {
  const found = options();
  const ports = typeof found.ports === 'string' ? found.ports.split(',').map(Number) : DEFAULT_PORTS;
  const needed = typeof found.require === 'string' ? found.require.split(',').map(Number) : [];
  if (!found['no-compose']) composePorts();

  const sockets = listening();
  const problems = [];
  for (const port of [...new Set([...ports, ...needed])]) {
    const here = sockets.filter(([, p]) => p === port).map(([address]) => address);
    if (here.length === 0) {
      if (needed.includes(port)) problems.push(`nothing is listening on ${port}`);
      else say(`port ${port}: nothing listening`);
      continue;
    }
    const open = here.filter((address) => !LOOPBACK.test(address));
    if (open.length > 0) problems.push(`port ${port} listens on ${open.join(', ')}, not only on loopback`);
    else say(`port ${port}: listening on ${[...new Set(here)].join(', ')} only`);
  }

  const others = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && !i.internal && i.family === 'IPv4')
    .map((i) => i.address);
  for (const address of others) {
    for (const port of ports) {
      if (await reachable(address, port)) problems.push(`port ${port} answers on ${address}`);
    }
  }
  say(`tried ${others.length} other address(es) of this machine`);
  if (problems.length > 0) throw new OperationError(problems.join('\n'));
  say('only this machine can reach the ports checked');
});
