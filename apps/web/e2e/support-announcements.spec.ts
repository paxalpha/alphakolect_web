import { expect, test } from '@playwright/test';
import { call, setUpFactor, signIn } from './support/browser';
import { identityLike, quote, releaseRelay, sql, startScheduler } from './support/database';
import { newBusiness, person } from './support/synthetic';

// An announcement and a FAQ from the platform team to one business, on the built web app, API and scheduler process,
// with synthetic data: the chosen business reads them and its owner is told; the other business gets neither the
// announcement nor the notice.

let stopScheduler: (() => void) | undefined;
test.beforeAll(() => {
  sql(`SELECT jobs.relay_hold('browser test');`);
  stopScheduler = startScheduler();
});
test.afterAll(() => stopScheduler?.());

test('an announcement reaches the business it is for, and only that one', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(180_000);
  const a = await newBusiness(request, 'news-a');
  const b = await newBusiness(request, 'news-b');
  const tag = a.business.split(' ').at(-1);
  const title = `Synthetic announcement ${tag}`;
  const question = `Synthetic question ${tag}?`;
  const admin = person('news-admin');

  await signIn(page, a, a.business);
  const membership = (await call(page, 'GET', '/v1/merchant/membership')).body as {
    merchant: { merchantId: string };
  };
  sql(`
    ${identityLike(admin.email, a.email)};
    INSERT INTO identity.platform_memberships (identity_id, role)
      SELECT id, 'super_admin' FROM identity.identities WHERE email = ${quote(admin.email)};
  `);

  const platformContext = await browser.newContext();
  const team = await platformContext.newPage();
  await team.goto('/platform/login');
  await team.getByLabel('Email').fill(admin.email);
  await team.getByLabel('Password').fill(a.password);
  await team.getByRole('button', { name: 'Sign in', exact: true }).click();
  await setUpFactor(team);
  await expect(team).toHaveURL(/\/platform$/);
  await team.goto('/platform/support/content');
  await team.getByLabel('Title').fill(title);
  await team.getByLabel('Words').fill('Synthetic words for one business.');
  await team.getByLabel(/Only these businesses/).fill(membership.merchant.merchantId);
  await team.getByRole('button', { name: 'Publish announcement' }).click();
  await expect(team.getByRole('list', { name: 'Published announcements' })).toContainText(title);
  await team.getByRole('textbox', { name: 'Question', exact: true }).fill(question);
  await team.getByLabel('Answer').fill('Synthetic answer.');
  await team.getByRole('button', { name: 'Add question' }).click();
  await expect(team.getByRole('list', { name: 'Questions' })).toContainText(question);

  // the scheduler's next pass, not its next minute. Held, it says so and tells nobody
  const due = `UPDATE jobs.schedules SET next_run_at = now(), last_result = NULL
     WHERE task = 'support.fan_out_announcements';`;
  sql(due);
  await expect(async () => {
    sql(`DO $$ BEGIN
      IF (SELECT last_result ->> 'outcome' FROM jobs.schedules WHERE task = 'support.fan_out_announcements')
         IS DISTINCT FROM 'relay_held' THEN RAISE EXCEPTION 'not yet'; END IF;
    END $$;`);
  }).toPass({ timeout: 60_000 });
  await page.goto('/notifications');
  await expect(page.getByText('No notifications.')).toBeVisible();

  releaseRelay();
  sql(due);
  await expect(async () => {
    await page.goto('/notifications');
    await expect(page.getByRole('heading', { level: 2, name: 'A new announcement' }).first()).toBeVisible({
      timeout: 2000,
    });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByRole('heading', { level: 2, name: 'A new announcement' })).toHaveCount(1);
  await page.goto('/support');
  await expect(page.getByRole('heading', { level: 3, name: title })).toBeVisible();
  await expect(page.getByText(question)).toBeVisible();

  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await signIn(other, b, b.business);
  await other.goto('/support');
  await expect(other.getByText(question)).toBeVisible();
  await expect(other.getByText(title)).toHaveCount(0);
  await other.goto('/notifications');
  await expect(other.getByText('No notifications.')).toBeVisible();
  expect((await call(other, 'GET', '/v1/platform/support/announcements')).status).toBe(403);
  await otherContext.close();
  await platformContext.close();
});
