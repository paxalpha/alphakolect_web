import { expect, test } from '@playwright/test';
import { call, setUpFactor, signIn } from './support/browser';
import { identityLike, quote, releaseRelay, sql, startScheduler } from './support/database';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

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
    merchant: { name: string };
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
  // A platform password alone moves no business: the second factor comes first.
  await expect(team).toHaveURL(/\/platform\/login\/enrol$/);
  const early = await call(
    team,
    'POST',
    '/v1/platform/merchants/01900000-0000-7000-8000-000000000000/transfer-ownership',
    {},
  );
  expect(early.status).toBe(403);
  expect(early.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');
  await setUpFactor(team);
  await expect(team).toHaveURL(/\/platform$/);
  await team.goto('/platform/support/content');
  await team.getByLabel('Title').fill(title);
  await team.getByLabel('Words').fill('Synthetic words for one business.');
  await team.getByRole('checkbox', { name: membership.merchant.name }).check();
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

  // Corrected words reach the business.
  await team.getByRole('button', { name: `Edit ${title}` }).click();
  const editing = team.getByRole('form', { name: 'Edit announcement' });
  await editing.getByLabel('New title').fill(`${title} corrected`);
  await editing.getByRole('button', { name: 'Save announcement' }).click();
  await expect(team.getByRole('list', { name: 'Published announcements' })).toContainText(
    `${title} corrected`,
  );
  await page.goto('/support');
  await expect(page.getByRole('heading', { level: 3, name: `${title} corrected` })).toBeVisible();

  await team.getByRole('button', { name: `Edit ${question}` }).click();
  const faq = team.getByRole('form', { name: 'Edit question' });
  await faq.getByLabel('New answer').fill('A corrected synthetic answer.');
  await faq.getByRole('button', { name: 'Save question' }).click();
  await expect(faq).toHaveCount(0);
  await page.reload();
  // An answer is folded under its question.
  await page.getByText(question).click();
  await expect(page.getByText('A corrected synthetic answer.')).toBeVisible();

  // The platform hands the second business to one of its staff.
  const heir = person('heir');
  const role = await call(other, 'POST', '/v1/merchant/roles', { name: 'Deputy' });
  expect(role.status).toBe(201);
  const { roleId } = role.body as { roleId: string };
  const granted = await call(other, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, {
    permissions: ['merchant.customers.read'],
  });
  expect(granted.status).toBe(200);
  const invited = await call(other, 'POST', '/v1/merchant/invitations', {
    kind: 'staff',
    roleId,
    email: heir.email,
  });
  expect(invited.status).toBe(201);
  const joined = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, heir.email, 'set-password'), password: heir.password },
  });
  expect(joined.status()).toBe(204);
  await team.goto('/platform');
  await expect(team.getByRole('list', { name: 'What you can do' })).toContainText('Businesses');
  await team.getByRole('link', { name: 'Businesses' }).click();
  await team.getByRole('button', { name: `View ${b.business}` }).click();
  const ownership = team.getByRole('region', { name: 'Ownership', exact: true });
  await ownership.getByLabel('New owner').selectOption({ label: heir.email });
  const transfers: string[] = [];
  team.on('request', (sent) => {
    if (sent.url().endsWith('/transfer-ownership')) transfers.push(sent.method());
  });
  // The first press only says what will happen; nothing is sent until it is confirmed.
  await ownership.getByRole('button', { name: 'Transfer ownership' }).click();
  await expect(ownership).toContainText(`${heir.email} will own the business.`);
  expect(transfers).toEqual([]);
  await ownership.getByRole('button', { name: 'Confirm transfer of ownership' }).click();
  await expect(ownership.getByRole('status')).toContainText(`${heir.email} is now the owner.`);
  const members = team.getByRole('table', { name: 'Business members' });
  await expect(members.getByRole('row').filter({ hasText: heir.email })).toContainText('Owner');
  await expect(members.getByRole('row').filter({ hasText: b.email })).toContainText('Staff');
  expect(transfers).toEqual(['POST']);
  await otherContext.close();
  await platformContext.close();
});
