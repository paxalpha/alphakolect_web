import { expect, test } from '@playwright/test';
import { call, enterSignIn, heading, signIn } from './support/browser';
import { mailedToken, person } from './support/synthetic';

// How a business and its staff come to exist through the pages the emails link to, with the mail catcher standing in
// for the mail: sign up, confirm the address, sign in; forget the password and choose another; invite a new person,
// who chooses a password.

test('a business signs up, confirms its address, signs in, resets its password and invites staff', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const owner = person('founder');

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
  await expect(staff.getByRole('alert')).toContainText('not the same');
  expect(staff.url()).not.toContain(setup);
  await staff.getByLabel('Repeat the password').fill(clerk.password);
  await staff.getByRole('button', { name: 'Save the password' }).click();
  await expect(staff.getByRole('status')).toContainText('Your password is saved');
  await signIn(staff, clerk, owner.business);
  await theirs.close();

  // A forgotten password: the old one stops working, and the link works once.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/login');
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
  await expect(page.getByRole('alert')).toContainText('expired or was already used');

  await enterSignIn(page, owner);
  await expect(page.getByRole('alert').filter({ hasText: 'not right' })).toBeVisible();
  await signIn(page, { ...owner, password: fresh }, owner.business);
  await expect(heading(page, owner.business)).toBeVisible();
});

test('a link without its token opens nothing', async ({ page }) => {
  for (const path of ['/verify-email', '/reset-password', '/set-password', '/accept-invitation']) {
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText('link is incomplete');
    await expect(page.getByRole('button')).toHaveCount(0);
  }
});
