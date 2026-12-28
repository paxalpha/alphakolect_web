import { execFileSync, spawn } from 'node:child_process';
import { openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { call, heading, section, setUpFactor } from '../e2e/support/browser';
import { API } from '../e2e/support/synthetic';
import { all, api, enter, mailed, newBusiness, type Json } from './support/business';
import { reconcile } from './support/reconcile';
import { area, redact, secret, type Scenario } from './support/record';

// What the person at the screen sees when things fail. THIS AREA STOPS SERVICES: the API, the database, the
// scheduler, the relay and the mail catcher. It therefore runs only in a dev container of its own (the CI job), and is
// left out in a codespace unless ACCEPT_STOPS_SERVICES=1 is given. Never set that where someone's preview matters.
//
// The only thing done in the database is taking and giving back a table lock, so that a request can be held while it
// is under way. Nothing is read or written there.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const STATE = `${ROOT}.devcontainer/.preview`;
const MAY_STOP = process.env.CODESPACE_NAME === 'ci-preview' || process.env.ACCEPT_STOPS_SERVICES === '1';

const SERVICES = {
  api: ['api', 'start'],
  web: ['web', 'start'],
  jobs: ['api', 'jobs'],
  relay: ['api', 'relay'],
};
type Service = keyof typeof SERVICES;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pidOf = (name: Service) => Number(readFileSync(`${STATE}/${name}.pid`, 'utf8').split(' ')[0]);
/** Each service is a process group of its own (.devcontainer/start.sh). */
function alive(name: Service) {
  try {
    // A process that has ended and is not yet collected (state Z) is not running.
    return !/\) Z /.test(readFileSync(`/proc/${pidOf(name)}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

const environments = new Map<Service, NodeJS.ProcessEnv>();
/** What each service was started with, kept so that it can be started again the same way. */
function remember() {
  for (const name of Object.keys(SERVICES) as Service[]) {
    const pairs = readFileSync(`/proc/${pidOf(name)}/environ`, 'utf8')
      .split('\0')
      .filter(Boolean);
    const env = Object.fromEntries(
      pairs.map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]),
    );
    expect(env.PATH, `the environment of the ${name} process`).toBeTruthy();
    environments.set(name, env as NodeJS.ProcessEnv);
  }
}

async function stop(name: Service, signal: NodeJS.Signals = 'SIGKILL') {
  if (!alive(name)) return;
  process.kill(-pidOf(name), signal);
  await expect.poll(() => alive(name), { timeout: 30_000 }).toBe(false);
}

function start(name: Service) {
  if (alive(name)) return;
  const [pkg, script] = SERVICES[name];
  const log = openSync(`${STATE}/logs/${name}.log`, 'a');
  const child = spawn('pnpm', ['--filter', `@alphakolect/${pkg}`, script!], {
    cwd: ROOT,
    env: environments.get(name),
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  writeFileSync(`${STATE}/${name}.pid`, `${child.pid} \n`);
}

const status = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(5000) }).then(
    (r) => r.status,
    () => 0,
  );
const health = async () =>
  `health: API ${await status(`${API}/v1/health`)}, through the web ${await status('http://127.0.0.1:3000/v1/health')}`;
const up = (url: string) => expect.poll(() => status(url), { timeout: 90_000 }).toBe(200);

const COMPOSE = ['compose', '-f', 'infrastructure/compose.yaml'];
const compose = (...args: string[]) =>
  execFileSync('docker', [...COMPOSE, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const holds = new Set<() => Promise<void>>();

/** Holds back every write to one table until released: reads carry on. */
async function hold(table: string) {
  const psql = spawn(
    'docker',
    [...COMPOSE, 'exec', '-T', 'postgres', 'psql', '-U', 'alphakolect', '-d', 'alphakolect', '-XqAt'],
    { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  let said = '';
  psql.stdout.on('data', (chunk) => (said += String(chunk)));
  const ended = new Promise((resolve) => psql.once('exit', resolve));
  psql.stdin.write(`BEGIN;\nLOCK TABLE ${table} IN EXCLUSIVE MODE;\n\\echo locked\n`);
  await expect.poll(() => said, { timeout: 30_000 }).toContain('locked');
  const release = async () => {
    holds.delete(release);
    if (!psql.stdin.writableEnded) psql.stdin.end('COMMIT;\n');
    await ended;
  };
  holds.add(release);
  return release;
}

/** Everything running again, whatever the last scenario left. */
async function restore() {
  for (const release of holds) await release();
  compose('up', '-d', '--wait');
  for (const name of Object.keys(SERVICES) as Service[]) start(name);
  await up(`${API}/v1/health`);
  await up('http://127.0.0.1:3000/v1/health');
}

const naira = (kobo: number) => `NGN ${(kobo / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
/** A statement, a stack trace or an address inside: none of it belongs on a page. */
const INTERNALS = /ECONNREFUSED|ECONNRESET|postgres|\bSELECT\b|\bat [\w.]+ \(|node_modules|127\.0\.0\.1/;

const visible = (locator: Locator, timeout = 30_000) =>
  locator
    .first()
    .waitFor({ state: 'visible', timeout })
    .then(
      () => true,
      () => false,
    );

test('failures', async ({ browser, request, playwright }) => {
  test.skip(!MAY_STOP, 'This area stops services: it runs only in a container of its own.');
  test.setTimeout(55 * 60_000);
  remember();
  const run = area('failures');
  const b = await newBusiness({ browser, request, playwright }, 'failures');
  const truth = b.page;

  /** A read by the observer, who keeps a session of their own and is never taken offline. */
  const read = async (path: string) => {
    try {
      return await api(truth, 'GET', path);
    } catch (error) {
      if (!String(error).includes('-> 401')) throw error;
      await call(truth, 'POST', '/v1/auth/refresh');
      return api(truth, 'GET', path);
    }
  };
  const count = async (path: string) => {
    await read('/v1/merchant/membership');
    return (await all(truth, path)).length;
  };

  const agent = await b.join('agent', 'Failure Agent', { kind: 'agent' });
  const c = await b.customer(agent);
  const c2 = await b.customer(agent);
  const held = async (id = c.id) =>
    (await read(`/v1/merchant/customers/${id}/savings`)).savings.amountMinor as string;
  const movements = () => count(`/v1/merchant/customers/${c.id}/savings/movements`);
  const remittances = () => count('/v1/merchant/remittances');

  // Money to start with, and one collection of its own amount waiting for each approval below.
  await b.handIn(agent, [await b.collect(agent, c.id, '1000000')], '1000000');
  const waiting = [50_000, 100_000, 150_000, 200_000, 250_000];
  for (const amount of waiting) await b.collect(agent, c.id, String(amount));

  // The person whose work is interrupted: the owner again, in a browser that can be cut off.
  const actor = await b.open();
  // What the page itself sends, read as it sends it: the browser does not always tell a listener a request's body.
  const written: { path: string; key: string | null; body: string }[] = [];
  await actor.exposeFunction('acceptanceSent', (one: (typeof written)[number]) => void written.push(one));
  await actor.addInitScript(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'POST' && request.url.includes('/v1/merchant/'))
        await (window as unknown as { acceptanceSent: (one: unknown) => Promise<void> }).acceptanceSent({
          path: new URL(request.url).pathname,
          key: request.headers.get('idempotency-key'),
          body: await request.clone().text(),
        });
      return send.call(window, request);
    };
  });
  await enter(actor, b.owner, b.name);

  const posts: { path: string; key: string | undefined }[] = [];
  actor.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/v1/merchant/'))
      posts.push({
        path: new URL(r.url()).pathname,
        key: r.headers()['idempotency-key'],
      });
  });
  const to = (suffix: string) => posts.filter((p) => p.path.endsWith(suffix));
  const sent = (suffix: string) => to(suffix).length;
  /** What a retry carried, without writing the key itself down. */
  const retried = (suffix: string) => {
    const [first, ...again] = to(suffix);
    if (!first || again.length === 0) return `${to(suffix).length} request sent: nothing was sent again`;
    const bodies = written.filter((w) => w.path.endsWith(suffix)).map((w) => w.body);
    if (bodies.length !== again.length + 1 || bodies.some((body) => body === ''))
      return `${again.length + 1} requests, but ${bodies.filter(Boolean).length} bodies seen: not proven`;
    const keys = again.every((p) => p.key === first.key) ? (first.key ? 'the same' : 'no') : 'DIFFERENT';
    const same = bodies.every((body) => body === bodies[0]);
    return `${again.length + 1} requests, ${keys} idempotency key, ${
      same ? 'identical bodies' : `DIFFERENT bodies: ${bodies.join(' then ')}`
    }`;
  };

  const scenario = (
    id: string,
    title: string,
    start: string,
    expected: string,
    body: (s: Scenario) => Promise<string | void>,
  ) =>
    run.scenario({ id, title, start, expected }, async (s) => {
      await restore();
      await actor.context().setOffline(false);
      posts.length = 0;
      written.length = 0;
      s.watch(actor);
      return body(s);
    });

  // ── the two money forms most used below ──
  const approval = () => section(actor, 'Approve a hand-in');
  const readyApproval = async (amount: number) => {
    await actor.goto('/remittances');
    await approval()
      .getByRole('checkbox', { name: new RegExp(`${naira(amount).replace('.', '\\.')} —`) })
      .check();
    await approval()
      .getByLabel(/Cash counted/)
      .fill(String(amount / 100));
    await approval().getByRole('button', { name: 'Review approval' }).click();
    return approval().getByRole('button', { name: /Confirm and approve|Approving/ });
  };
  const net = (amount: number) => amount - amount / 100;

  const withdrawal = () => section(actor, 'Withdrawals and moves');
  const readyWithdrawal = async (amount: number) => {
    await actor.goto(`/customers/${c.id}`);
    await withdrawal().getByLabel('Action').selectOption('savings');
    await withdrawal()
      .getByLabel('Movement amount (NGN)')
      .fill(String(amount / 100));
    await withdrawal().getByRole('button', { name: 'Review movement' }).click();
    return withdrawal().getByRole('button', { name: /Confirm withdrawal record|Saving/ });
  };
  const recorded = () => actor.getByRole('status').filter({ hasText: 'Cash withdrawal recorded.' });
  const unknown = () => actor.getByText('The outcome is unknown.', { exact: false });
  const approvalUnknown = () => actor.getByText('The approval outcome is unknown.', { exact: false });

  /** The same request again until the server takes it; a claim left by a dead process lasts two minutes. */
  const retryUntilRecorded = async () => {
    const from = Date.now();
    let refusals = 0;
    while (Date.now() - from < 6 * 60_000) {
      await withdrawal().getByRole('button', { name: 'Retry the same request' }).click();
      if (await visible(recorded(), 15_000)) return { seconds: (Date.now() - from) / 1000, refusals };
      refusals += 1;
      await sleep(20_000);
    }
    throw new Error(`still refused after ${refusals} retries`);
  };

  const posted = async (
    s: Scenario,
    before: { held: string; rows: number },
    amount: number,
    rows: () => Promise<number>,
    wallet = () => held(),
  ) => {
    const after = { held: await wallet(), rows: await rows() };
    s.money('customer savings', before.held, after.held);
    s.check(
      BigInt(after.held) - BigInt(before.held) === BigInt(amount) && after.rows === before.rows + 1,
      `posted once: savings changed by ${BigInt(after.held) - BigInt(before.held)} kobo (expected ${amount}), ` +
        `records ${before.rows} to ${after.rows}`,
    );
  };
  const nothing = async (
    s: Scenario,
    before: { held: string; rows: number },
    rows: () => Promise<number>,
  ) => {
    const after = { held: await held(), rows: await rows() };
    s.money('customer savings while unanswered', before.held, after.held);
    s.check(
      after.held === before.held && after.rows === before.rows,
      `nothing posted: savings ${before.held} to ${after.held}, records ${before.rows} to ${after.rows}`,
    );
  };
  const snapshot = async (rows: () => Promise<number>) => ({ held: await held(), rows: await rows() });

  /** The API is killed while the request waits to write; held on past the database's ten seconds for a statement. */
  const killDuring = async (table: string, button: Locator) => {
    const release = await hold(table);
    await button.click();
    await sleep(2000);
    await stop('api');
    await sleep(12_000);
    await release();
  };

  /**
   * The API commits only when it says so, so one killed while it waits takes the work back with it. To kill it after
   * the commit, the answer is taken from it first and never handed to the browser.
   */
  const killAfter = async (url: string, button: Locator) => {
    let cut!: () => void;
    let notCut!: (error: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      cut = resolve;
      notCut = reject;
    });
    await actor.route(url, async (route) => {
      // Anything but the change itself goes on as if nothing were here.
      if (route.request().method() !== 'POST') return route.fallback();
      try {
        const answer = await route.fetch();
        expect(answer.status(), 'the answer the person never gets').toBeLessThan(300);
        await stop('api');
        await route.abort();
        cut();
      } catch (error) {
        notCut(error);
      }
    });
    await button.click();
    // Taken away only once the request is settled: removed while its handler still waits, the library lets the request
    // through by itself, and the abort then finds it already gone.
    await done;
    await actor.unroute(url);
    expect(alive('api')).toBe(false);
  };

  for (const [id, committed] of [
    ['F-01', false],
    ['F-02', true],
  ] as const) {
    await scenario(
      id,
      `API killed during a hand-in approval, ${committed ? 'after' : 'before'} the commit`,
      `one collection waiting; ${committed ? 'approved, and the API killed before the answer arrives' : 'the approval is held inside the database when the API is killed'}`,
      'the page says the outcome is unknown; nothing half posted; checking and resubmitting posts exactly once',
      async (s) => {
        const amount = committed ? waiting[1]! : waiting[0]!;
        const before = await snapshot(remittances);
        const button = await readyApproval(amount);
        if (committed) await killAfter('**/v1/merchant/remittances', button);
        else await killDuring('savings.remittances', button);
        const said = await visible(approvalUnknown());
        const now = (await actor.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200);
        s.check(
          said,
          `with the API dead the page says the approval outcome is unknown: ${said}; it reads: ${now}`,
        );
        await s.shot(actor, 'unknown');
        const text = await actor.locator('body').innerText();
        s.check(!INTERNALS.test(text), 'no internal detail on the page');
        const down = await health();
        start('api');
        await up(`${API}/v1/health`);
        if (!committed) await nothing(s, before, remittances);
        if (!said) {
          await s.shot(actor, 'after-restart');
          return `${down}; the unknown state was not on the page to act on`;
        }
        await approval().getByRole('button', { name: 'Check submitted hand-in' }).click();
        const resubmit = approval().getByRole('button', { name: 'Resubmit the same hand-in' });
        if (committed) {
          s.check(
            await visible(actor.getByRole('region', { name: 'Hand-in reconciliation' })),
            'the check finds it approved and shows it',
          );
          s.check((await resubmit.count()) === 0, 'no resubmit is offered for a hand-in already approved');
        } else {
          s.check(
            await visible(resubmit),
            'the check finds it still waiting and offers the same hand-in again',
          );
          await resubmit.click();
          s.check(
            await visible(actor.getByRole('status').filter({ hasText: 'Approved:' })),
            'approved on resubmit',
          );
        }
        await posted(s, before, net(amount), remittances);
        await s.shot(actor, 'after');
        return `${down} while dead; then posted once; ${retried('/remittances')}`;
      },
    );
  }

  for (const [id, committed] of [
    ['F-03', false],
    ['F-04', true],
  ] as const) {
    await scenario(
      id,
      `API killed during a withdrawal (payout), ${committed ? 'after' : 'before'} the commit`,
      `a customer with savings; ${committed ? 'recorded, and the API killed before the answer arrives' : 'the withdrawal is held inside the database when the API is killed'}`,
      'the page says the outcome is unknown; nothing half posted; retrying the same request posts exactly once',
      async (s) => {
        const before = await snapshot(movements);
        const button = await readyWithdrawal(10_000);
        if (committed) await killAfter('**/withdrawals', button);
        else await killDuring('savings.movements', button);
        const said = await visible(unknown());
        s.check(said, `with the API dead the page says the outcome is unknown: ${said}`);
        await s.shot(actor, 'unknown');
        s.check(!INTERNALS.test(await actor.locator('body').innerText()), 'no internal detail on the page');
        const down = await health();
        start('api');
        await up(`${API}/v1/health`);
        if (!committed) await nothing(s, before, movements);
        const retry = await retryUntilRecorded();
        await posted(s, before, -10_000, movements);
        await s.shot(actor, 'after');
        const carried = retried('/withdrawals');
        s.check(carried === '2 requests, the same idempotency key, identical bodies', carried);
        return `${down} while dead; recorded on retry after ${retry.seconds}s; ${carried}`;
      },
    );
  }

  await scenario(
    'F-20',
    'API down when the browser reconnects, with a withdrawal unanswered',
    'the API killed before a withdrawal is confirmed; the browser then goes offline and online, which reloads the page’s data',
    'the unanswered withdrawal stays on screen, and retrying it posts once',
    async (s) => {
      const before = await snapshot(movements);
      const button = await readyWithdrawal(10_000);
      await stop('api');
      await button.click();
      s.check(await visible(unknown()), 'says the outcome is unknown');
      await actor.context().setOffline(true);
      await sleep(1000);
      await actor.context().setOffline(false);
      await sleep(8000);
      const kept = (await actor.getByRole('button', { name: 'Retry the same request' }).count()) === 1;
      const now = (await actor.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200);
      s.check(kept, `the retry is still offered after the reload failed: ${kept}; the page reads: ${now}`);
      s.check(
        (await actor.getByText('may be out of date').count()) > 0,
        'and the page says the figures may be out of date',
      );
      await s.shot(actor, 'after-reconnect');
      start('api');
      await up(`${API}/v1/health`);
      if (!kept) return 'the unanswered withdrawal was lost from the screen';
      await retryUntilRecorded();
      await posted(s, before, -10_000, movements);
      return retried('/withdrawals');
    },
  );

  await scenario(
    'F-05',
    'Database slower than its limit during a withdrawal',
    'writes held for 13 seconds while the withdrawal is confirmed; nothing is killed',
    'the page says the outcome is unknown; nothing posted; one retry posts once',
    async (s) => {
      const before = await snapshot(movements);
      const button = await readyWithdrawal(10_000);
      const release = await hold('savings.movements');
      await button.click();
      await sleep(13_000);
      await release();
      s.check(await visible(unknown()), 'the page says the outcome is unknown');
      await s.shot(actor, 'unknown');
      await nothing(s, before, movements);
      const retry = await retryUntilRecorded();
      await posted(s, before, -10_000, movements);
      return `recorded after ${retry.seconds}s with ${retry.refusals} refusals`;
    },
  );

  await scenario(
    'F-06',
    'Slow answer within the limit during an approval',
    'writes held for 6 seconds while the approval is confirmed',
    'the button shows it is working and cannot be pressed again; posted once',
    async (s) => {
      const amount = waiting[2]!;
      const before = await snapshot(remittances);
      const button = await readyApproval(amount);
      const release = await hold('savings.remittances');
      await button.click();
      await sleep(2000);
      const busy = approval().getByRole('button', { name: 'Approving…' });
      s.check((await busy.count()) === 1 && (await busy.isDisabled()), 'shows Approving… and is disabled');
      await s.shot(actor, 'waiting');
      await sleep(4000);
      await release();
      s.check(
        await visible(actor.getByRole('status').filter({ hasText: 'Approved:' })),
        'then says Approved',
      );
      s.check(sent('/remittances') === 1, `${sent('/remittances')} approval request sent`);
      await posted(s, before, net(amount), remittances);
    },
  );

  await scenario(
    'F-07',
    'Browser offline when a withdrawal is confirmed, then back',
    'the confirmation is on screen and the connection is lost',
    'the page says the outcome is unknown; back online, retrying posts once',
    async (s) => {
      const before = await snapshot(movements);
      const button = await readyWithdrawal(10_000);
      await actor.context().setOffline(true);
      await button.click();
      s.check(await visible(unknown()), 'says the outcome is unknown');
      await s.shot(actor, 'offline');
      await nothing(s, before, movements);
      await actor.context().setOffline(false);
      await sleep(3000);
      s.check((await movements()) === before.rows, 'nothing was sent by itself on reconnecting');
      await withdrawal().getByRole('button', { name: 'Retry the same request' }).click();
      s.check(await visible(recorded()), 'recorded on retry');
      await posted(s, before, -10_000, movements);
    },
  );

  await scenario(
    'F-08',
    'Browser offline when a hand-in is approved, then back',
    'the confirmation is on screen and the connection is lost',
    'unknown outcome; checking while offline says it could not check; back online, resubmitting posts once',
    async (s) => {
      const amount = waiting[3]!;
      const before = await snapshot(remittances);
      const button = await readyApproval(amount);
      await actor.context().setOffline(true);
      await button.click();
      s.check(await visible(approvalUnknown()), 'says the approval outcome is unknown');
      const check = approval().getByRole('button', { name: 'Check submitted hand-in' });
      await check.click();
      s.check(await visible(actor.getByText('The records could not be checked.')), 'offline check says so');
      await s.shot(actor, 'offline');
      await nothing(s, before, remittances);
      await actor.context().setOffline(false);
      await check.click();
      const resubmit = approval().getByRole('button', { name: 'Resubmit the same hand-in' });
      s.check(await visible(resubmit), 'back online the same hand-in can be resubmitted');
      await resubmit.click();
      s.check(await visible(actor.getByRole('status').filter({ hasText: 'Approved:' })), 'approved');
      await posted(s, before, net(amount), remittances);
    },
  );

  await scenario(
    'F-09',
    'Browser offline when an agent records a collection, then back',
    'the agent page, a customer chosen and the amount reviewed',
    'the page says the outcome is unknown; back online, retrying records one collection',
    async (s) => {
      const collections = () => count(`/v1/merchant/collections?status=recorded`);
      const page = await b.open();
      s.watch(page);
      await page.goto('/agent');
      await page.getByLabel('Email').fill(agent.email);
      await page.getByLabel('Password').fill(agent.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      const form = section(page, 'Record a collection');
      await form.getByRole('button', { name: 'Find', exact: true }).click();
      await form.getByRole('radio', { name: new RegExp(c2.name) }).check();
      await form.getByLabel('Cash collected (NGN)').fill('500');
      await form.getByRole('button', { name: 'Review', exact: true }).click();
      const before = await collections();
      await page.context().setOffline(true);
      await form.getByRole('button', { name: 'Confirm and record' }).click();
      s.check(
        await visible(page.getByText('The outcome is still unknown.', { exact: false })),
        'says unknown',
      );
      await s.shot(page, 'offline');
      s.check((await collections()) === before, 'nothing recorded while offline');
      await page.context().setOffline(false);
      await form.getByRole('button', { name: 'Retry this entry' }).click();
      s.check(await visible(page.getByRole('status').filter({ hasText: 'Recorded ' })), 'recorded on retry');
      const after = await collections();
      s.money('collections waiting (count)', String(before), String(after));
      s.check(after === before + 1, `one collection: ${before} to ${after}`);
    },
  );

  await scenario(
    'F-10',
    'Browser offline when an opening balance is reversed',
    'a customer with an opening balance; the reversal form filled in and the connection lost',
    'the person is told it could not be done; nothing is sent later by itself',
    async (s) => {
      const c3 = await b.customer(agent);
      await read('/v1/merchant/membership');
      await api(truth, 'POST', `/v1/merchant/customers/${c3.id}/opening-balances`, {
        wallet: 'savings',
        amountMinor: '20000',
        reason: 'Invented opening balance',
      });
      const reversed = async () =>
        Boolean((await read(`/v1/merchant/customers/${c3.id}/opening-balances`)).items[0].reversedAt);
      const before = await held(c3.id);
      await actor.goto(`/customers/${c3.id}`);
      await actor.getByRole('button', { name: 'Reverse', exact: true }).click();
      const form = actor.getByRole('group', { name: 'Reverse the opening balance' });
      await form.getByLabel(/Reason for reversing/).fill('Invented mistake');
      await actor.context().setOffline(true);
      await form.getByRole('button', { name: 'Confirm reversal' }).click();
      const told = await visible(form.getByRole('alert'), 10_000);
      s.check(told, `offline, the page says it could not be done within 10s: ${told}`);
      await s.shot(actor, 'offline');
      await actor.context().setOffline(false);
      await sleep(5000);
      const after = await held(c3.id);
      s.money('customer savings', before, after);
      s.check(
        !(await reversed()) && after === before,
        `nothing sent by itself on reconnecting: reversed ${await reversed()}`,
      );
      await s.shot(actor, 'back-online');
    },
  );

  await scenario(
    'F-11',
    'Page reloaded while an approval is under way',
    'the approval is held in the database when the person reloads',
    'one request, posted once; the browser sends nothing again; the hand-in is listed afterwards',
    async (s) => {
      const amount = waiting[4]!;
      const before = await snapshot(remittances);
      const button = await readyApproval(amount);
      const release = await hold('savings.remittances');
      await button.click();
      await sleep(1500);
      await actor.reload();
      await sleep(3000);
      await s.shot(actor, 'reloaded');
      await release();
      await sleep(3000);
      await actor.reload();
      s.check(await visible(section(actor, 'Past remittances').getByText(naira(amount))), 'listed as past');
      s.check(sent('/remittances') === 1, `${sent('/remittances')} approval request sent`);
      await posted(s, before, net(amount), remittances);
    },
  );

  for (const [id, how] of [
    ['F-12', 'reload'],
    ['F-13', 'back'],
  ] as const) {
    await scenario(
      id,
      how === 'reload'
        ? 'Page reloaded while a withdrawal is under way'
        : 'Back button while a withdrawal is under way',
      'the withdrawal is held in the database when the person leaves the confirmation',
      'one request, posted once; nothing is sent again; the customer page then shows it',
      async (s) => {
        const before = await snapshot(movements);
        await actor.goto('/customers');
        const button = await readyWithdrawal(10_000);
        const release = await hold('savings.movements');
        await button.click();
        await sleep(1500);
        if (how === 'reload') await actor.reload();
        else await actor.goBack();
        await sleep(3000);
        await s.shot(actor, 'left');
        const offered = await actor.getByText('The outcome is unknown.', { exact: false }).count();
        await release();
        await sleep(3000);
        await actor.goto(`/customers/${c.id}`);
        await visible(section(actor, 'Savings'));
        await s.shot(actor, 'after');
        s.check(sent('/withdrawals') === 1, `${sent('/withdrawals')} withdrawal request sent`);
        await posted(s, before, -10_000, movements);
        return `after ${how} the page ${offered ? 'still says' : 'no longer says anything about'} the pending request`;
      },
    );
  }

  /** Services that have gone are written down, so that the next scenario does not hide it. */
  const survivors = async (s: Scenario, names: Service[]) => {
    for (const name of names) {
      const ok = alive(name);
      const why = ok
        ? ''
        : redact(readFileSync(`${STATE}/logs/${name}.log`, 'utf8').slice(-4000))
            .split('\n')
            .filter((line) => /Error|error|terminat/.test(line))
            .slice(-3)
            .join(' / ')
            .slice(0, 400);
      s.check(ok, `the ${name} process is still running${ok ? '' : `: it exited. ${why}`}`);
    }
  };

  await scenario(
    'F-14',
    'Database restarted under a signed-in user',
    'the owner on a customer page; API, scheduler and relay connected',
    'every service stays up and the page works again without signing in',
    async (s) => {
      await actor.goto(`/customers/${c.id}`);
      await visible(section(actor, 'Savings'));
      const before = await held();
      compose('restart', 'postgres');
      compose('up', '-d', '--wait');
      await sleep(8000);
      await survivors(s, ['api', 'web', 'jobs', 'relay']);
      const seen = await health();
      await actor.reload();
      const shown = await visible(section(actor, 'Savings'));
      await s.shot(actor, 'after-restart');
      s.check(shown && !actor.url().includes('/login'), `the page shows the customer again: ${shown}`);
      await restore();
      s.money('customer savings', before, await held());
      return seen;
    },
  );

  await scenario(
    'F-15',
    'Database down while a signed-in user carries on',
    'the database stopped; the owner reloads a page, then comes back after it starts',
    'an error that can be retried, not a sign-out, with nothing internal in it; all services stay up',
    async (s) => {
      await actor.goto(`/customers/${c.id}`);
      await visible(section(actor, 'Savings'));
      const before = await held();
      compose('stop', 'postgres');
      await actor.reload();
      const failed = await visible(actor.getByRole('alert'), 60_000);
      const text = await actor.locator('body').innerText();
      await s.shot(actor, 'down');
      s.check(failed, 'the page shows an error');
      s.check(
        !actor.url().includes('/login'),
        `the person is not sent to sign in (${new URL(actor.url()).pathname})`,
      );
      s.check(!INTERNALS.test(text), 'no internal detail on the page');
      const down = await health();
      compose('up', '-d', '--wait');
      await sleep(5000);
      await survivors(s, ['api', 'web', 'jobs', 'relay']);
      for (const name of ['api', 'jobs', 'relay'] as const) start(name);
      await up(`${API}/v1/health`);
      await actor.reload();
      s.check(
        await visible(section(actor, 'Savings')),
        'after the database is back the page works, still signed in',
      );
      s.money('customer savings', before, await held());
      return `${down} with the database down; the page said: ${text.replace(/\s+/g, ' ').slice(0, 160)}`;
    },
  );

  await scenario(
    'F-16',
    'Scheduler and relay stopped for a while, then started',
    'both stopped; a support ticket opened meanwhile; a platform administrator watching',
    'no notice while stopped; exactly one after they start, and still one after they are restarted again',
    async (s) => {
      const administrator = {
        email: `platform-${randomBytes(4).toString('hex')}@example.test`,
        password: `synthetic ${randomBytes(12).toString('hex')}`,
      };
      secret(administrator.password);
      const env = Object.fromEntries(
        readFileSync(`${ROOT}infrastructure/.env`, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
      execFileSync(
        'pnpm',
        [
          '--filter',
          '@alphakolect/api',
          'admin:bootstrap',
          '--',
          '--email',
          administrator.email,
          '--allow-additional',
        ],
        {
          cwd: ROOT,
          env: {
            ...process.env,
            DATABASE_MIGRATOR_URL: `postgresql://alphakolect_migrator:${env.DB_MIGRATOR_PASSWORD}@127.0.0.1:5436/alphakolect`,
            WEB_APP_URL: 'http://localhost:3000',
          },
          stdio: 'pipe',
        },
      );
      const token = await mailed(request, administrator.email, 'set-password');
      await request.post(`${API}/v1/auth/password/setup`, {
        data: { token, password: administrator.password },
      });
      const platform = await b.open();
      s.watch(platform);
      await platform.goto('/platform/login');
      await platform.getByLabel('Email').fill(administrator.email);
      await platform.getByLabel('Password').fill(administrator.password);
      await platform.getByRole('button', { name: 'Sign in', exact: true }).click();
      const factor = await setUpFactor(platform);
      secret(factor.secret, ...factor.recoveryCodes);
      await expect(platform).toHaveURL(/\/platform$/);
      const notices = async () =>
        ((await api(platform, 'GET', '/v1/notifications?limit=100')).items as Json[]).filter(
          (n) => n.title === 'A new support ticket',
        ).length;
      await sleep(8000);
      const before = await notices();

      await stop('jobs', 'SIGTERM');
      await stop('relay', 'SIGTERM');
      await read('/v1/merchant/membership');
      await api(truth, 'POST', '/v1/merchant/support/tickets', {
        category: 'other',
        subject: 'Invented question',
        message: 'Invented message while the background services are stopped.',
      });
      await sleep(70_000);
      const stopped = await notices();
      s.check(stopped === before, `no notice while stopped (${before} to ${stopped})`);
      await platform.goto('/platform/jobs');
      await visible(platform.getByRole('table', { name: 'Scheduled tasks' }));
      await s.shot(platform, 'jobs-stopped');
      const pageWhileStopped = await platform.getByRole('table', { name: 'Scheduled tasks' }).innerText();
      const seen = await health();

      start('jobs');
      start('relay');
      await expect.poll(notices, { timeout: 90_000 }).toBeGreaterThan(before);
      await sleep(20_000);
      const caughtUp = await notices();
      await stop('jobs');
      await stop('relay');
      start('jobs');
      start('relay');
      await sleep(30_000);
      const again = await notices();
      s.money('ticket notices (count)', String(before), String(again));
      s.check(caughtUp === before + 1, `caught up once: ${before} to ${caughtUp}`);
      s.check(again === before + 1, `still one after another restart: ${again}`);
      await platform.goto('/platform/jobs');
      await visible(platform.getByRole('table', { name: 'Scheduled tasks' }));
      await s.shot(platform, 'jobs-started');
      const failures = (
        (await api(platform, 'GET', '/v1/platform/jobs/scheduled-tasks')).items as Json[]
      ).filter((t) => t.consecutiveFailures > 0);
      s.check(failures.length === 0, `${failures.length} scheduled tasks failing after the restart`);
      run.file(
        'F-16-jobs-page.txt',
        `While stopped for about 70s:\n${pageWhileStopped}\n\nAfter:\n${await platform.getByRole('table', { name: 'Scheduled tasks' }).innerText()}\n`,
      );
      return `${seen} with scheduler and relay stopped; one notice after start and after a second restart`;
    },
  );

  await scenario(
    'F-17',
    'Mail catcher down, then back',
    'the catcher stopped; a password reset asked for on the sign-in pages',
    'the same answer is shown; nothing arrives twice; asking again once it is back delivers one message',
    async (s) => {
      const mails = async () => {
        const found = await request.get(
          `http://127.0.0.1:8025/api/v1/search?query=${encodeURIComponent(`to:"${agent.email}" subject:password`)}`,
        );
        return ((await found.json()) as { messages?: unknown[] }).messages?.length ?? 0;
      };
      const before = await mails();
      const ask = async () => {
        const page = await b.open();
        s.watch(page);
        await page.goto('/forgot-password');
        await page.getByLabel('Email').fill(agent.email);
        await page.getByRole('button').click();
        await sleep(3000);
        const said = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
        await s.shot(page, 'asked');
        return said;
      };
      compose('stop', 'mailpit');
      const whileDown = await ask();
      await sleep(5000);
      const seen = await health();
      s.check(alive('api'), 'the API stays up with the catcher down');
      s.check(!INTERNALS.test(whileDown), 'nothing internal on the page');
      compose('up', '-d', '--wait');
      await sleep(30_000);
      const lost = await mails();
      await ask();
      await expect.poll(mails, { timeout: 30_000 }).toBeGreaterThan(lost);
      await sleep(5000);
      const after = await mails();
      s.money('reset messages to the address (count)', String(before), String(after));
      s.check(
        lost - before <= 1,
        `the first request delivered ${lost - before} messages 30s after the catcher came back`,
      );
      s.check(after === lost + 1, `asking again delivered ${after - lost}`);
      return `${seen}; page while down: "${whileDown.slice(0, 160)}"; the first message ${lost === before ? 'was not retried and never arrived' : 'arrived later'}`;
    },
  );

  await scenario(
    'F-18',
    'No personal detail or secret in the logs',
    'every log the services and the database wrote during all of the above',
    'no password, code, token, email address, phone number, customer name or address',
    async (s) => {
      const logs = new Map<string, string>(
        readdirSync(`${STATE}/logs`).map((name) => [name, readFileSync(`${STATE}/logs/${name}`, 'utf8')]),
      );
      logs.set('database', compose('logs', '--no-color', 'postgres'));
      for (const [name, text] of logs) {
        const found: string[] = [];
        if (redact(text) !== text) found.push('a password, code or token');
        if (text.includes(`-${b.id}@example.test`)) found.push('an email address');
        if (b.customers.some((x) => text.includes(x.name))) found.push('a customer name');
        if (b.customers.some((x) => text.includes(x.phone))) found.push('a phone number');
        if (text.includes(`Invented Row ${b.id}`)) found.push('a customer address');
        s.check(found.length === 0, `${name}: ${found.join(', ') || 'clean'} (${text.length} characters)`);
      }
    },
  );

  await scenario(
    'F-19',
    'Sign-in limit reached',
    'a staff member who keeps giving the wrong password',
    'a plain message to wait; the right password is refused until the wait ends, then works',
    async (s) => {
      const roleId = await b.role('Reader', ['merchant.customers.read']);
      const member = await b.join('limit', 'Limit Person', { kind: 'staff', roleId });
      const page = await b.open();
      s.watch(page);
      const limited = page.getByText('Too many attempts.', { exact: false });
      let wait = 0;
      page.on('response', (r) => {
        if (r.url().endsWith('/v1/auth/login') && r.status() === 429)
          wait = Number(r.headers()['retry-after'] ?? 0);
      });
      await page.goto('/login');
      const attempt = async (password: string) => {
        await page.getByLabel('Email').fill(member.email);
        await page.getByLabel('Password').fill(password);
        const answered = page.waitForResponse((r) => r.url().endsWith('/v1/auth/login'));
        await page.getByRole('button', { name: 'Sign in' }).click();
        return (await answered).status();
      };
      let tries = 0;
      while (tries < 20 && (await attempt('an invented wrong password')) !== 429) tries += 1;
      s.check(await visible(limited), `refused after ${tries} wrong passwords with a message to wait`);
      await s.shot(page, 'limited');
      const right = await attempt(member.password);
      s.check(right === 429, `the right password during the wait answers ${right}`);
      s.check(wait > 0 && wait <= 900, `the server says to wait ${wait}s`);
      const message = (await page.getByRole('alert').first().innerText()).replace(/\s+/g, ' ');
      await sleep((wait + 5) * 1000);
      await page.goto('/login');
      await page.getByLabel('Email').fill(member.email);
      await page.getByLabel('Password').fill(member.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      s.check(await visible(heading(page, b.name)), 'after the wait the right password signs in');
      await s.shot(page, 'after-wait');
      return `message: "${message}"; wait asked: ${wait}s; signed in after it`;
    },
  );

  await restore();
  await call(truth, 'POST', '/v1/auth/refresh');
  await reconcile(run, b, 'F-99');
  await b.close();
  expect(run.faults()).toEqual([]);
});
