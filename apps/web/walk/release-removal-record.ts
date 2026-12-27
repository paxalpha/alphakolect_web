import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { api } from './api';
import { check, step } from './capture';

const COMPOSE = fileURLToPath(new URL('../../../infrastructure/compose.yaml', import.meta.url));
const PENDING = 'Not final yet: there is no record of it outside this server so far.';
const RECORDED = 'Removal recorded outside this server.';

// What the operator's script does once the off-machine store has confirmed its write. No application role may, so it
// is done in the CI job's own throwaway database. The script and the store are not run here.
const markRecorded = (customerId: string) =>
  execFileSync(
    'docker',
    [
      ...['compose', '-f', COMPOSE, 'exec', '-T', 'postgres'],
      ...['psql', '-U', 'alphakolect', '-d', 'alphakolect', '-At', '-v', 'ON_ERROR_STOP=1', '-c'],
      `SELECT customers.mark_removals_recorded(ARRAY['${customerId}']::uuid[], now())`,
    ],
    { encoding: 'utf8' },
  ).trim();

/** The page of a removed customer says whether the removal is recorded off the server: first not, then recorded. */
export async function removalRecord(o: Page, customerId: string) {
  const main = () => o.getByRole('main').innerText();
  const stored = async () => (await api(o, 'GET', `/v1/merchant/customers/${customerId}`)).removalRecordedAt;
  const show = async (name: string) => {
    await step(o, name, async () => {
      await o.goto(`/customers/${customerId}`);
      await o.getByText('Details removed on', { exact: true }).waitFor();
    });
    return main();
  };

  const straightAway = await main();
  check(
    'straight after removing, the page says the removal is not yet recorded off the server',
    straightAway.includes(PENDING) && !straightAway.includes(RECORDED),
    straightAway.includes(PENDING) ? 'not final yet' : straightAway.slice(0, 200).replace(/\s+/g, ' '),
  );
  const before = await show('r12b-removal-not-yet-recorded');
  check(
    'and still says so when the page is opened again',
    (await stored()) === null && before.includes(PENDING) && !before.includes(RECORDED),
    `recorded at ${await stored()}`,
  );
  const marked = markRecorded(customerId);
  const after = await show('r12c-removal-recorded');
  check(
    'once the record is confirmed the page says it is recorded off the server',
    marked === '1' && !!(await stored()) && after.includes(RECORDED) && !after.includes(PENDING),
    `${marked} marked, recorded at ${await stored()}`,
  );
}
