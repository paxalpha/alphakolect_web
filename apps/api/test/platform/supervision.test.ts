import { describe, expect, it } from 'vitest';
import { createSupervisor } from '../../src/platform/supervision.js';

function harness(env: Record<string, string | undefined>) {
  const events: string[] = [];
  const control = new AbortController();
  const supervisor = createSupervisor({
    env,
    sleep: async (ms) => void events.push(`sleep ${ms}`),
    send: (argument) => events.push(argument),
  });
  return { events, control, supervisor };
}

describe('supervision', () => {
  it('only waits when systemd is not listening', async () => {
    const { events, control, supervisor } = harness({ WATCHDOG_USEC: '30000000' });
    supervisor.ready();
    await supervisor.wait(60_000, control.signal);
    expect(events).toEqual(['sleep 60000']);
  });

  it('says it is ready, and alive at a third of the watchdog limit while it waits', async () => {
    const { events, control, supervisor } = harness({ NOTIFY_SOCKET: '/run/x', WATCHDOG_USEC: '30000000' });
    supervisor.ready();
    await supervisor.wait(25_000, control.signal);
    expect(events).toEqual([
      '--ready',
      'WATCHDOG=1',
      'sleep 10000',
      'WATCHDOG=1',
      'sleep 10000',
      'WATCHDOG=1',
      'sleep 5000',
    ]);
  });

  it('waits plainly when no watchdog is set', async () => {
    const { events, control, supervisor } = harness({ NOTIFY_SOCKET: '/run/x' });
    await supervisor.wait(5_000, control.signal);
    expect(events).toEqual(['sleep 5000']);
  });

  it('stops signalling once told to stop', async () => {
    const { events, control, supervisor } = harness({ NOTIFY_SOCKET: '/run/x', WATCHDOG_USEC: '30000000' });
    control.abort();
    await supervisor.wait(25_000, control.signal);
    expect(events).toEqual([]);
  });
});
