import { expect, test, type Page } from '@playwright/test';
import { call, fitsPhone, setUpFactor, signIn } from './support/browser';
import { identityLike, quote, releaseRelay, sql, startRelay } from './support/database';
import { newBusiness, person } from './support/synthetic';

// A support ticket from a business to the platform team and back, on the built web app, API and relay process, with
// synthetic data: each side is told by a notice that carries none of the text, and nobody else gets anything.

let stopRelay: (() => void) | undefined;
test.beforeAll(() => {
  releaseRelay();
  stopRelay = startRelay();
});
test.afterAll(() => stopRelay?.());

const navigation = (page: Page, name: string) => page.getByRole('navigation', { name });

/** Reload the notices until the relay has delivered one with this title. */
async function told(page: Page, path: string, title: string) {
  await expect(async () => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 2, name: title, exact: true }).first()).toBeVisible({
      timeout: 2000,
    });
  }).toPass({ timeout: 30_000 });
}

test('a ticket is opened, answered and answered back, each side told by a notice', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(180_000);
  const a = await newBusiness(request, 'support-a');
  const b = await newBusiness(request, 'support-b');
  const subject = `Synthetic question ${a.business.split(' ').at(-1)}`;
  const question = 'Synthetic question text that no notice may carry.';
  const answer = 'Synthetic answer text that no notice may carry.';
  const admin = person('support-admin');
  const colleague = { email: `colleague-${a.email}`, password: a.password };

  await signIn(page, a, a.business);
  const merchant = `(SELECT mm.merchant_id FROM tenancy.merchant_memberships mm
     JOIN identity.identities i ON i.id = mm.identity_id WHERE i.email = ${quote(a.email)} AND mm.kind = 'owner')`;
  sql(`
    ${identityLike(colleague.email, a.email)};
    INSERT INTO tenancy.roles (merchant_id, name) VALUES (${merchant}, 'No support');
    INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
      SELECT merchant_id, id, 'merchant.branches.read' FROM tenancy.roles
       WHERE merchant_id = ${merchant} AND name = 'No support';
    INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id)
      SELECT r.merchant_id, i.id, 'staff', r.id FROM tenancy.roles r, identity.identities i
       WHERE r.merchant_id = ${merchant} AND r.name = 'No support' AND i.email = ${quote(colleague.email)};
    ${identityLike(admin.email, a.email)};
    INSERT INTO identity.platform_memberships (identity_id, role)
      SELECT id, 'super_admin' FROM identity.identities WHERE email = ${quote(admin.email)};
  `);

  // the business asks while the relay is held: the ticket is saved, and no notice leaves yet
  sql(`SELECT jobs.relay_hold('browser test');`);
  await navigation(page, 'Sections').getByRole('link', { name: 'Support', exact: true }).click();
  await page.getByLabel('Subject').fill(subject);
  await page.getByLabel('Message').fill(question);
  await page.getByRole('button', { name: 'Send ticket' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Your ticket was sent.' })).toBeVisible();
  await page.getByRole('link', { name: subject }).click();
  await expect(page.getByRole('heading', { level: 1, name: subject })).toBeVisible();
  const ticketUrl = new URL(page.url()).pathname;
  const ticketId = ticketUrl.split('/').at(-1)!;
  await fitsPhone(page);

  // the team is told, answers and waits for the business
  const platformContext = await browser.newContext();
  const team = await platformContext.newPage();
  await team.goto('/platform/login');
  await team.getByLabel('Email').fill(admin.email);
  await team.getByLabel('Password').fill(a.password);
  await team.getByRole('button', { name: 'Sign in', exact: true }).click();
  await setUpFactor(team);
  await expect(team).toHaveURL(/\/platform$/);
  await team.goto('/platform/notifications');
  await expect(team.getByText('No notifications.')).toBeVisible();
  releaseRelay();
  await told(team, '/platform/notifications', 'A new support ticket');
  // once, after the wait as much as at any time
  await team.waitForTimeout(3000);
  await team.reload();
  await expect(
    team.getByRole('heading', { level: 2, name: 'A new support ticket', exact: true }),
  ).toHaveCount(1);
  await expect(team.getByText(question)).toHaveCount(0);
  await navigation(team, 'Platform sections').getByRole('link', { name: 'Support', exact: true }).click();
  await team.getByRole('link', { name: subject }).click();
  await expect(team.getByText(question)).toBeVisible();
  await team.getByLabel('Your reply').fill(answer);
  await team.getByRole('button', { name: 'Send reply' }).click();
  await expect(team.getByText(answer)).toBeVisible();
  await team.getByRole('button', { name: 'Mark as waiting for the business' }).click();
  await expect(team.getByText('State: Waiting for the business')).toBeVisible();
  await fitsPhone(team);

  // the business is told, without the words, reads the answer and replies
  await told(page, '/notifications', 'A support reply is waiting');
  await expect(page.getByText(answer)).toHaveCount(0);
  await page.goto(ticketUrl);
  await expect(page.getByText(answer)).toBeVisible();
  await page.getByLabel('Your reply').fill('Thank you.');
  await page.getByRole('button', { name: 'Send reply' }).click();
  await expect(page.getByText('State: Open')).toBeVisible();
  await told(team, '/platform/notifications', 'A reply on a support ticket');

  // another business, and a colleague without the permission
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await signIn(other, b, b.business);
  await other.goto('/support');
  await expect(other.getByText('No tickets yet.')).toBeVisible();
  expect((await call(other, 'GET', `/v1/merchant/support/tickets/${ticketId}`)).status).toBe(404);
  expect(
    (
      await call(
        other,
        'POST',
        `/v1/merchant/support/tickets/${ticketId}/messages`,
        { message: 'x' },
        { idempotencyKey: 'browser-other-business' },
      )
    ).status,
  ).toBe(404);
  await other.goto('/notifications');
  await expect(other.getByText('No notifications.')).toBeVisible();
  await otherContext.close();

  const colleagueContext = await browser.newContext();
  const staff = await colleagueContext.newPage();
  await signIn(staff, colleague, a.business);
  await expect(navigation(staff, 'Sections').getByRole('link', { name: 'Support', exact: true })).toHaveCount(
    0,
  );
  await staff.goto('/support');
  await expect(staff.getByRole('main').getByRole('alert')).toContainText('does not include support tickets');
  expect((await call(staff, 'GET', `/v1/merchant/support/tickets/${ticketId}`)).status).toBe(403);
  await staff.goto('/notifications');
  await expect(staff.getByText('No notifications.')).toBeVisible();

  // the same colleague, now with the permission but limited to a branch: the owner's ticket, which has none, is not theirs
  sql(`
    INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
      SELECT merchant_id, id, p FROM tenancy.roles, unnest(ARRAY['merchant.support.read', 'merchant.support.create']) p
       WHERE merchant_id = ${merchant} AND name = 'No support';
    INSERT INTO tenancy.branches (merchant_id, name) VALUES (${merchant}, 'Synthetic branch');
    UPDATE tenancy.merchant_memberships SET branch_id =
        (SELECT id FROM tenancy.branches WHERE merchant_id = ${merchant} AND name = 'Synthetic branch')
     WHERE identity_id = (SELECT id FROM identity.identities WHERE email = ${quote(colleague.email)});
  `);
  await staff.goto('/support');
  await expect(staff.getByText('No tickets yet.')).toBeVisible();
  await expect(staff.getByText(subject)).toHaveCount(0);
  expect((await call(staff, 'GET', `/v1/merchant/support/tickets/${ticketId}`)).status).toBe(404);
  await colleagueContext.close();
  await platformContext.close();
});
