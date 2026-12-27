import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { totpCode } from '../demo/totp.mjs';
import {
  call,
  confirmFactor,
  enterAppCode,
  enterRecoveryCode,
  enterSignIn,
  heading,
  offerRecoveryCode,
  section,
  signIn,
  fitsPhone,
} from './support/browser';
import { mailedToken, person, type Person } from './support/synthetic';

// The two tests share one business, in order: the first creates it, the second sets it up and works in it.
test.describe.configure({ mode: 'serial' });
let founder: Person;

// How a business and its staff come to exist through the pages the emails link to, with the mail catcher standing in
// for the mail: sign up, confirm the address, sign in; forget the password and choose another; invite a new person,
// who chooses a password.

test('a business signs up, confirms its address, signs in, resets its password and invites staff', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const owner: Person = (founder = { ...person('founder'), owner: true });

  await page.goto('/login');
  await page.getByRole('link', { name: 'Create a business account' }).click();
  await page.getByLabel('Business name').fill(owner.business);
  await page.getByLabel('Your email address').fill(owner.email);
  await page.getByLabel('New password').fill(owner.password);
  await page.getByLabel('Repeat the password').fill(owner.password);
  await page.getByRole('button', { name: 'Create the business account' }).click();
  await expect(page.getByRole('status')).toContainText('on its way');

  // Until the address is confirmed there is no way in.
  await enterSignIn(page, owner);
  await expect(page.getByRole('alert').filter({ hasText: 'Confirm your email address first' })).toBeVisible();

  const token = await mailedToken(request, owner.email, 'verify-email');
  await page.goto(`/verify-email#token=${token}`);
  await expect(page.getByRole('button', { name: 'Confirm my email address' })).toBeVisible();
  expect(page.url()).not.toContain(token);
  expect(page.url()).not.toContain('#');
  await page.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(page.getByRole('status')).toContainText('confirmed');

  // The link works once.
  await page.goto(`/verify-email#token=${token}`);
  await page.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'expired or was already used' })).toBeVisible();

  await signIn(page, owner, owner.business);

  // A new person is invited as staff and chooses their own password.
  const clerk = person('clerk');
  const role = await call(page, 'POST', '/v1/merchant/roles', { name: 'Clerk' });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  const granted = await call(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, {
    permissions: ['merchant.customers.read'],
  });
  expect(granted.status).toBe(200);
  const invited = await call(page, 'POST', '/v1/merchant/invitations', {
    email: clerk.email,
    kind: 'staff',
    roleId,
  });
  expect(invited.status).toBe(201);

  const theirs = await browser.newContext();
  const staff = await theirs.newPage();
  const setup = await mailedToken(request, clerk.email, 'set-password');
  await staff.goto(`/set-password#token=${setup}`);
  await staff.getByLabel('New password').fill(clerk.password);
  await staff.getByLabel('Repeat the password').fill(`${clerk.password} `);
  await staff.getByRole('button', { name: 'Save the password' }).click();
  await expect(staff.getByRole('alert').filter({ hasText: 'not the same' })).toBeVisible();
  expect(staff.url()).not.toContain(setup);
  await staff.getByLabel('Repeat the password').fill(clerk.password);
  await staff.getByRole('button', { name: 'Save the password' }).click();
  await expect(staff.getByRole('status')).toContainText('Your password is saved');
  await signIn(staff, clerk, owner.business);

  // Staff who need no second factor may still add one, after giving the password again.
  await staff.getByRole('link', { name: 'Second factor' }).click();
  await staff.getByRole('button', { name: 'Set up the second factor' }).click();
  await staff.getByLabel('Your password').fill('not the password at all');
  await staff.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(staff.getByRole('alert').filter({ hasText: 'password is not right' })).toBeVisible();
  await staff.getByLabel('Your password').fill(clerk.password);
  await staff.getByRole('button', { name: 'Continue', exact: true }).click();
  await confirmFactor(staff);
  await expect(heading(staff, owner.business)).toBeVisible();
  await theirs.close();

  // A forgotten password: the old one stops working, and the link works once.
  await page.getByRole('button', { name: 'Sign out' }).click();
  // Signing out goes to the sign-in page by itself; going there at the same moment would cut that off.
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Your email address').fill(owner.email);
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByRole('status')).toContainText('on its way');
  const reset = await mailedToken(request, owner.email, 'reset-password');
  const fresh = `${owner.password} changed`;
  await page.goto(`/reset-password#token=${reset}`);
  await page.getByLabel('New password').fill(fresh);
  await page.getByLabel('Repeat the password').fill(fresh);
  await page.getByRole('button', { name: 'Save the password' }).click();
  await expect(page.getByRole('status')).toContainText('Your password is changed');

  await page.goto(`/reset-password#token=${reset}`);
  await page.getByLabel('New password').fill(`${fresh} again`);
  await page.getByLabel('Repeat the password').fill(`${fresh} again`);
  await page.getByRole('button', { name: 'Save the password' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'expired or was already used' })).toBeVisible();

  await enterSignIn(page, owner);
  await expect(page.getByRole('alert').filter({ hasText: 'not right' })).toBeVisible();
  // The new password does not remove the second factor.
  await enterSignIn(page, { ...owner, password: fresh });

  // A wrong code is refused and nothing opens; the right one then does.
  await expect(page).toHaveURL(/\/login\/code$/);
  await page.getByLabel('Code from your authenticator app').fill(totpCode(owner.factor!.secret, 100));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'code is not right' })).toBeVisible();
  expect((await page.request.get('/v1/merchant/membership')).status()).toBe(401);
  await enterAppCode(page, owner.factor!);
  await expect(heading(page, owner.business)).toBeVisible();
  founder = { ...owner, password: fresh };
});

test('a new business sets itself up on its own pages, and its agent records a collection', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(150_000);
  const owner = founder;
  const agent = person('agent');
  const name = `Synthetic Customer ${randomInt(100_000, 999_999)}`;

  const spent = owner.factor!.recoveryCodes[0]!;
  await signIn(page, owner, owner.business);
  await page.getByRole('link', { name: 'Set up' }).click();
  await expect(heading(page, 'Set up the business')).toBeVisible();

  const branches = section(page, 'Branches');
  await expect(branches).toContainText('No branch yet');
  await branches.getByLabel('Name of a new branch').fill('Main branch');
  await branches.getByRole('button', { name: 'Add the branch' }).click();
  await expect(branches.getByRole('status')).toContainText('Branch Main branch added.');
  await expect(branches.getByRole('listitem')).toHaveText(['Main branch']);

  const packages = section(page, 'Savings packages');
  await packages.getByLabel('Name of a new package').fill('Daily savings');
  await packages.getByLabel(/Amount, or minimum/).fill('500');
  await packages.getByLabel('The fee is').selectOption({ label: 'A percentage of each collection' });
  await packages.getByLabel('Fee rate').selectOption({ label: '1%' });
  await packages.getByRole('button', { name: 'Add the package' }).click();
  await expect(packages.getByRole('status')).toContainText('Package Daily savings added.');
  await expect(packages.getByRole('row').filter({ hasText: 'Daily savings' })).toContainText(
    '1% of each collection',
  );

  const roles = section(page, 'Roles');
  await roles.getByLabel('Name of a new role').fill('Teller');
  await roles.locator('input[name="permission"][value="merchant.customers.read"]').check();
  await roles.getByRole('button', { name: 'Add the role' }).click();
  await expect(roles.getByRole('status')).toContainText('Role Teller added.');
  await expect(roles.getByRole('listitem').filter({ hasText: 'Teller' })).toContainText('1 permissions');

  const invitations = section(page, 'Invitations');
  await invitations.getByLabel('Name of the person to invite').fill('Ada Agent');
  await invitations.getByLabel('Email address of the person to invite').fill(agent.email);
  await invitations.getByLabel('They join as').selectOption({ label: 'Agent (records collections)' });
  await invitations.getByRole('button', { name: 'Send the invitation' }).click();
  await expect(invitations.getByRole('status')).toContainText(`An invitation was emailed to ${agent.email}`);
  await expect(invitations.getByRole('row').filter({ hasText: agent.email })).toContainText('Waiting');

  // The invited agent chooses a password from the emailed link.
  const link = await mailedToken(request, agent.email, 'set-password');
  const theirs = await browser.newContext();
  const phone = await theirs.newPage();
  await phone.goto(`/set-password#token=${link}`);
  await phone.getByLabel('New password').fill(agent.password);
  await phone.getByLabel('Repeat the password').fill(agent.password);
  await phone.getByRole('button', { name: 'Save the password' }).click();
  await expect(phone.getByRole('status')).toContainText('Your password is saved');

  // A customer on the package, put there by the manager.
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('link', { name: 'Add a customer' }).click();
  // On a wide screen the fields do not run the width of the page; on a phone the form still fits.
  await page.setViewportSize({ width: 1366, height: 768 });
  const field = await page.getByLabel('Full name').boundingBox();
  expect(field!.width).toBeLessThanOrEqual(480);
  await fitsPhone(page);
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Phone').fill(`+23482${randomInt(10_000_000, 99_999_999)}`);
  await page.getByLabel('Agent').selectOption({ label: 'Ada Agent' });
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(heading(page, name)).toBeVisible();
  await page.getByRole('button', { name: 'Enrol' }).click();
  await expect(page.getByText('Saved. The package applies now.')).toBeVisible();

  // The agent records the cash on their own page.
  await phone.goto('/agent');
  await phone.getByLabel('Email').fill(agent.email);
  await phone.getByLabel('Password').fill(agent.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone.getByText(owner.business)).toBeVisible();
  await phone.getByLabel('Find a customer').fill(name);
  await phone.getByRole('button', { name: 'Find' }).click();
  await phone.getByRole('radio', { name: new RegExp(name) }).check();
  await phone.getByLabel(/Cash collected/).fill('1000');
  await phone.getByRole('button', { name: 'Review' }).click();
  await phone.getByRole('button', { name: 'Confirm and record' }).click();
  await expect(phone.getByRole('status').filter({ hasText: 'Recorded NGN 1,000.00' })).toBeVisible();
  await theirs.close();

  // The manager approves it, and the balance is the package's rule applied once.
  await page.getByRole('link', { name: 'Remittances' }).click();
  await page.getByRole('checkbox').check();
  await page.getByLabel(/Cash counted/).fill('1,000');
  await page.getByRole('button', { name: 'Review approval' }).click();
  await page.getByRole('button', { name: 'Confirm and approve' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved: 1 collection' })).toContainText(
    'cash NGN 1,000.00, fees NGN 10.00',
  );
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await expect(section(page, 'Today')).toContainText('Awaiting approval: 0');
  await page.getByRole('link', { name: 'Find a customer' }).click();
  await page.getByRole('link', { name: name }).click();
  await expect(section(page, 'Savings')).toContainText('Savings balanceNGN 990.00');
  await section(page, 'Savings')
    .getByRole('list', { name: 'Savings history' })
    .getByRole('link', { name: '2100 Customer savings' })
    .click();
  await expect(page).toHaveURL(/\/ledger\/accounts\/.+from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
  // Asked of the whole page first, so that a failure shows what it says instead.
  await expect(page.getByRole('main')).toContainText('Running balance');
  const lines = page.getByRole('table', { name: 'Statement lines' });
  // 1,000.00 in, less the 10.00 fee.
  await expect(lines).toContainText('NGN 990.00');

  // A recovery code works once: the one this test signed in with is refused, another is taken.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await enterSignIn(page, owner);
  await offerRecoveryCode(page, spent);
  await expect(page.getByRole('alert').filter({ hasText: 'code is not right' })).toBeVisible();
  expect((await page.request.get('/v1/merchant/membership')).status()).toBe(401);
  await page.getByRole('button', { name: 'Use the authenticator app' }).click();
  await enterRecoveryCode(page, owner.factor!);
  await expect(heading(page, owner.business)).toBeVisible();
});

test('a link without its token opens nothing', async ({ page }) => {
  for (const path of ['/verify-email', '/reset-password', '/set-password', '/accept-invitation']) {
    await page.goto(path);
    await expect(page.getByRole('alert').filter({ hasText: 'link is incomplete' })).toBeVisible();
    await expect(page.getByRole('button')).toHaveCount(0);
  }
});
