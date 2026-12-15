import { expect, test } from '@playwright/test';
import { call, enterSignIn, heading, section, setUpFactor, signIn } from './support/browser';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

test('business settings enforce read and update permissions independently', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90_000);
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

    await theirs.getByRole('button', { name: 'Sign out' }).click();
    await expect(theirs).toHaveURL(/\/login$/);
    await grant(['merchant.profile.update']);
    await enterSignIn(theirs, staff);
    await setUpFactor(theirs);
    await expect(heading(theirs, owner.business)).toBeVisible();

    let profileReads = 0;
    theirs.on('request', (req) => {
      if (req.method() === 'GET' && new URL(req.url()).pathname === '/v1/merchant/profile') profileReads++;
    });
    await settingsLink.click();
    const rename = section(theirs, 'Rename business');
    const newName = rename.getByLabel('New business name');
    const save = rename.getByRole('button', { name: 'Save business name' });
    await expect(profile).toHaveCount(0);
    await newName.fill('   ');
    await save.click();
    await expect(rename.getByRole('alert')).toContainText('Enter a business name of 1 to 120 characters.');

    const renamed = `${owner.business} renamed`;
    await newName.fill(`  ${renamed}  `);
    await save.click();
    await expect(rename.getByRole('status')).toHaveText('Business name saved.');
    await expect(newName).toHaveValue(renamed);
    const banner = theirs.getByRole('banner');
    await expect(banner.getByText(renamed, { exact: true })).toBeVisible();
    expect(profileReads).toBe(0);
    expect(await call(theirs, 'GET', '/v1/merchant/profile')).toMatchObject({ status: 403, body: forbidden });

    // A role change while the form is open still has to be enforced by the API.
    await grant([]);
    await newName.fill('Unsaved rename');
    const [denied] = await Promise.all([
      theirs.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/v1/merchant/profile' &&
          response.request().method() === 'PATCH',
      ),
      save.click(),
    ]);
    expect(denied.status()).toBe(403);
    expect(await denied.json()).toMatchObject(forbidden);
    await expect(rename.getByRole('alert')).toContainText('Your account is not allowed to do this.');
    await expect(banner.getByText(renamed, { exact: true })).toBeVisible();

    await page.goto('/settings');
    await expect(section(page, 'Business profile')).toContainText(renamed);
    await expect(section(page, 'Rename business').getByLabel('New business name')).toHaveValue(renamed);
  } finally {
    await context.close();
  }
});
