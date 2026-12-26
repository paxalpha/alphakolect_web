// What a background process tells systemd (docs/operations/BACKGROUND_SERVICES.md): that it is ready and, while it waits
// between passes, that it is alive. Nothing is said from inside a pass, so a pass that hangs stops the signals and
// systemd restarts the service (WatchdogSec). Without NOTIFY_SOCKET, as in development and tests, it only waits.
import { execFile } from 'node:child_process';

export type Supervisor = Readonly<{
  /** The configuration and the database role are checked: the service has started. */
  ready: () => void;
  /** Wait `ms` between passes, saying often enough meanwhile that the process is alive. */
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
}>;

export type SupervisorDeps = Readonly<{
  env: Record<string, string | undefined>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  send?: (argument: string) => void;
}>;

function systemdNotify(argument: string): void {
  // Needs NotifyAccess=all in the unit, since the sender is a child of the service's main process.
  execFile('systemd-notify', [argument], (error) => {
    if (error) process.stderr.write('systemd-notify failed\n');
  });
}

export function createSupervisor({ env, sleep, send = systemdNotify }: SupervisorDeps): Supervisor {
  if (!env.NOTIFY_SOCKET) return { ready: () => {}, wait: sleep };
  // A third of the watchdog's limit, so that one late signal does not restart a healthy process.
  const every = Math.floor(Number(env.WATCHDOG_USEC) / 3000);
  return {
    ready: () => send('--ready'),
    wait: async (ms, signal) => {
      if (!(every > 0)) return sleep(ms, signal);
      for (let left = ms; left > 0 && !signal.aborted; left -= every) {
        send('WATCHDOG=1');
        await sleep(Math.min(every, left), signal);
      }
    },
  };
}
