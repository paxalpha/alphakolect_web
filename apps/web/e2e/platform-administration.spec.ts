import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { call, section, setUpFactor, signIn } from './support/browser';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

async function setPassword(request: APIRequestContext, identity: { email: string; password: string }) {
  const token = await mailedToken(request, identity.email, 'set-password');
  expect(
    (
      await request.post(`${API}/v1/auth/password/setup`, {
        data: { token, password: identity.password },
      })
    ).status(),
  ).toBe(204);
}

async function signInToPlatform(page: Page, identity: { email: string; password: string }) {
  await page.goto('/platform/login');
  await page.getByLabel('Email').fill(identity.email);
  await page.getByLabel('Password').fill(identity.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/platform\/login\/enrol$/);
  const back = page.getByRole('link', { name: 'Back to sign in' });
  await expect(back).toHaveAttribute('href', '/platform/login');
  const factor = await setUpFactor(page);
  await expect(page).toHaveURL(/\/platform$/);
  return factor;
}

test('platform admins manage businesses and audit history while read grants and merchant sessions stay isolated', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const tenant = await newBusiness(request, 'platform-tenant');
  const other = await newBusiness(request, 'platform-other');
  const admin = { ...person('platform-admin'), email: 'platform-e2e@example.test' };
  await setPassword(request, admin);

  const tenantContext = await browser.newContext();
  const tenantPage = await tenantContext.newPage();
  await signIn(tenantPage, tenant, tenant.business);
  await tenantPage.goto('/platform/audit');
  await expect(tenantPage.getByRole('main').getByRole('alert')).toContainText(
    'A platform team session is required',
  );
  expect((await call(tenantPage, 'GET', '/v1/platform/merchants')).status).toBe(403);

  await page.setViewportSize({ width: 390, height: 844 });
  const factor = await signInToPlatform(page, admin);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/platform\/login$/);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.getByLabel('Email').fill(admin.email);
    await page.getByLabel('Password').fill(admin.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/platform\/login\/code$/);
    const back = page.getByRole('link', { name: 'Back to sign in' });
    await expect(back).toHaveAttribute('href', '/platform/login');
    if (attempt === 0) await back.click();
  }
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await page.getByLabel('Recovery code', { exact: true }).fill(factor.recoveryCodes[0]!);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/platform$/);
  expect((await call(page, 'GET', '/v1/merchant/membership')).status).toBe(403);
  await page.getByRole('link', { name: 'Businesses' }).click();
  const directory = page.getByRole('table', { name: 'Platform businesses' });
  const row = directory.getByRole('row').filter({ hasText: tenant.business });
  await expect(directory.getByRole('rowheader', { name: other.business })).toBeVisible();
  await row.getByRole('button').click();
  const details = section(page, 'Business details');
  const memberTable = details.getByRole('table', { name: 'Business members' });
  await expect(memberTable.getByRole('rowheader', { name: tenant.email })).toBeVisible();
  await expect(memberTable.getByText(other.email)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const tenantId = await details.locator('dd').first().innerText();

  const lifecycle = section(page, 'Business lifecycle');
  await lifecycle.getByRole('button', { name: 'Deactivate business', exact: true }).click();
  await lifecycle.getByRole('button', { name: 'Cancel' }).click();
  await expect(row).toContainText('Active');
  await lifecycle.getByRole('button', { name: 'Deactivate business', exact: true }).click();
  const reason = 'Synthetic platform lifecycle verification';
  await lifecycle.getByLabel('Reason').fill(reason);
  await lifecycle.getByRole('button', { name: 'Confirm deactivate business' }).click();
  await expect(row).toContainText('Deactivated');
  expect((await call(tenantPage, 'GET', '/v1/merchant/membership')).status).toBe(401);
  await lifecycle.getByRole('button', { name: 'Reactivate business', exact: true }).click();
  await lifecycle.getByRole('button', { name: 'Confirm reactivate business' }).click();
  await expect(row).toContainText('Active');

  await details.getByRole('link', { name: 'Audit this business' }).click();
  await expect(page.getByLabel('Business reference')).toHaveValue(tenantId);
  const trail = page.getByRole('table', { name: 'Platform audit history' });
  await expect(trail.getByRole('rowheader', { name: 'platform.merchant_reactivated' })).toBeVisible();
  await page.getByLabel('Event identifier').fill('platform.merchant_deactivated');
  await page.getByRole('button', { name: 'Show activity' }).click();
  const off = trail.getByRole('row').filter({ hasText: 'platform.merchant_deactivated' });
  await expect(off).toHaveCount(1);
  await off.getByText('Event details', { exact: true }).click();
  await expect(off).toContainText(reason);
  await expect(trail.getByRole('rowheader', { name: 'platform.merchant_reactivated' })).toHaveCount(0);

  const staff = person('platform-reader');
  const created = await call(page, 'POST', '/v1/platform/staff', { email: staff.email, role: 'support' });
  expect(created.status).toBe(201);
  const grantPath = `/v1/platform/staff/${(created.body as { platformMembershipId: string }).platformMembershipId}/permissions`;
  const grant = async (permissions: string[]) =>
    expect((await call(page, 'PUT', grantPath, { permissions })).status).toBe(200);
  await grant(['platform.merchants.read']);
  await setPassword(request, staff);
  const staffContext = await browser.newContext();
  const staffPage = await staffContext.newPage();
  await signInToPlatform(staffPage, staff);
  await staffPage.goto('/platform/merchants');
  await staffPage.getByRole('button', { name: `View ${tenant.business}` }).click();
  await expect(section(staffPage, 'Business members').getByText(tenant.email)).toBeVisible();
  await expect(section(staffPage, 'Business lifecycle')).toHaveCount(0);
  expect(
    (await call(staffPage, 'POST', `/v1/platform/merchants/${tenantId}/deactivate`, { reason })).status,
  ).toBe(403);
  await staffPage.goto('/platform/audit');
  await expect(staffPage.getByRole('main').getByRole('alert')).toContainText(
    'cannot read the platform audit history',
  );
  await grant(['platform.audit.read']);
  await staffPage.goto('/platform/merchants');
  await expect(staffPage.getByRole('main').getByRole('alert')).toContainText(
    'cannot view platform businesses',
  );
  expect((await call(staffPage, 'GET', '/v1/platform/merchants')).status).toBe(403);
  await staffPage.getByRole('link', { name: 'Platform audit' }).click();
  await expect(staffPage.getByRole('table', { name: 'Platform audit history' })).toBeVisible();
  await staffContext.close();
  await tenantContext.close();
});
