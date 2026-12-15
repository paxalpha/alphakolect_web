import { expect, test } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

test('business settings require sign-in and respect read-only access', async ({ page, browser, request }) => {
  const owner = await newBusiness(request, 'settings-owner');
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page, owner, owner.business);

  const role = await call(page, 'POST', '/v1/merchant/roles', { name: 'Profile staff' });
  expect(role.status).toBe(201);
  const { roleId } = role.body as { roleId: string };
  const grant = async (permissions: string[]) => {
    expect(
      (await call(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions })).status,
    ).toBe(200);
  };
  await grant(['merchant.profile.read']);
  const staff = person('profile-staff');
  expect(
    (await call(page, 'POST', '/v1/merchant/invitations', { email: staff.email, kind: 'staff', roleId }))
      .status,
  ).toBe(201);
  const setup = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, staff.email, 'set-password'), password: staff.password },
  });
  expect(setup.status()).toBe(204);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const theirs = await context.newPage();
    await signIn(theirs, staff, owner.business);
    const settingsLink = theirs.getByRole('link', { name: 'Settings', exact: true });
    await settingsLink.click();
    await expect(heading(theirs, 'Business settings')).toBeVisible();
    const profile = section(theirs, 'Business profile');
    await expect(profile).toContainText(owner.business);
    await expect(profile).toContainText('Active');
    await expect(section(theirs, 'Rename business')).toHaveCount(0);
    const forbidden = { error: { code: 'FORBIDDEN' } };
    const refused = await call(theirs, 'PATCH', '/v1/merchant/profile', { name: 'Refused rename' });
    expect(refused).toMatchObject({ status: 403, body: forbidden });

    await grant([]);
    await theirs.goto('/settings');
    await expect(theirs.getByRole('main').getByRole('alert')).toContainText(
      'Your account is not allowed to access business settings.',
    );
    await expect(settingsLink).toHaveCount(0);
    await expect(profile).toHaveCount(0);
    await expect(section(theirs, 'Rename business')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
