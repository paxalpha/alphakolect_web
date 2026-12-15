import { expect, test } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { call, heading, section, signIn } from './support/browser';
import { listed } from './support/business';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

test('the owner manages a role and staff can only read it', async ({ page, request, browser }, testInfo) => {
  test.setTimeout(90_000);
  const owner = await newBusiness(request, 'roles-owner');
  await signIn(page, owner, owner.business);
  await page.getByRole('link', { name: 'Roles', exact: true }).click();
  await expect(heading(page, 'Roles')).toBeVisible();

  const name = 'Synthetic reviewer';
  await page.getByLabel('Name of a new role').fill(name);
  await page.locator('input[name="permission"][value="merchant.roles.read"]').check();
  await page.getByRole('button', { name: 'Add the role', exact: true }).click();
  const link = page.getByRole('link', { name, exact: true });
  await expect(link).toBeVisible();
  const role = (await listed<Schemas['Role']>(page, '/v1/merchant/roles')).find(
    (item) => item.name === name,
  )!;
  const href = `/roles/${role.roleId}`;
  const endpoint = `/v1/merchant/roles/${role.roleId}`;
  await expect(link).toHaveAttribute('href', href);
  await page.screenshot({ path: testInfo.outputPath('p13-roles-directory-desktop.png'), fullPage: true });
  await link.click();
  await expect(heading(page, name)).toBeVisible();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  const rolesReadDescription = 'See the roles and the permissions each role has.';
  await expect(section(page, 'Role permissions')).toContainText(rolesReadDescription);

  const reader = person('role-reader');
  expect(
    (
      await call(page, 'POST', '/v1/merchant/invitations', {
        email: reader.email,
        kind: 'staff',
        roleId: role.roleId,
      })
    ).status,
  ).toBe(201);
  const setup = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, reader.email, 'set-password'), password: reader.password },
  });
  expect(setup.status()).toBe(204);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const view = await context.newPage();
    await signIn(view, reader, owner.business);
    await view.getByRole('link', { name: 'Roles', exact: true }).click();
    await expect(heading(view, 'Roles')).toBeVisible();
    await expect(view.getByRole('link', { name, exact: true })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Add the role' })).toHaveCount(0);
    await view.screenshot({ path: testInfo.outputPath('p13-roles-directory-phone.png'), fullPage: true });
    const catalogueRequests: string[] = [];
    view.on('request', (req) => {
      if (new URL(req.url()).pathname === '/v1/merchant/permissions') catalogueRequests.push(req.url());
    });
    await view.goto(href);
    await expect(heading(view, name)).toBeVisible();
    await expect(section(view, 'Role permissions')).toContainText('merchant.roles.read');
    expect(catalogueRequests).toHaveLength(0);
    await expect(
      view.getByRole('button', { name: /Rename role|Archive role|Restore role|Edit permissions/ }),
    ).toHaveCount(0);
    const forbidden = { status: 403, body: { error: { code: 'FORBIDDEN' } } };
    expect(await call(view, 'PATCH', endpoint, { status: 'archived' })).toMatchObject(forbidden);
    expect(await call(view, 'PUT', `${endpoint}/permissions`, { permissions: [] })).toMatchObject(forbidden);

    await view.screenshot({ path: testInfo.outputPath('p13-roles-detail-phone.png'), fullPage: true });
    const permissions = section(page, 'Role permissions');
    await permissions.getByRole('button', { name: 'Edit permissions' }).click();
    await expect(permissions.locator('input[value="merchant.roles.read"]')).toBeChecked();
    await page.screenshot({ path: testInfo.outputPath('p13-roles-detail-desktop.png'), fullPage: true });
    await permissions.locator('input[value="merchant.customers.read"]').check();
    await permissions.getByRole('button', { name: 'Save permissions' }).click();
    await expect(permissions.getByRole('status')).toHaveText('Role permissions saved.');
    const grants = ['merchant.customers.read', 'merchant.roles.read'];
    expect(await call(view, 'GET', endpoint)).toMatchObject({ status: 200, body: { permissions: grants } });
    expect((await call(view, 'GET', '/v1/merchant/customers')).status).toBe(200);

    const lifecycle = section(page, 'Role lifecycle');
    const renamed = 'Synthetic senior reviewer';
    await lifecycle.getByRole('button', { name: 'Rename role' }).click();
    await lifecycle.getByLabel('Role name').fill(renamed);
    await lifecycle.getByRole('button', { name: 'Save role name' }).click();
    await expect(heading(page, renamed)).toBeVisible();
    await expect(lifecycle.getByRole('status')).toHaveText('Role renamed.');
    await expect(page).toHaveURL(new RegExp(`${href}$`));

    await lifecycle.getByRole('button', { name: 'Archive role' }).click();
    await lifecycle.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Active', { exact: true })).toBeVisible();
    await lifecycle.getByRole('button', { name: 'Archive role' }).click();
    await lifecycle.getByRole('button', { name: 'Confirm archive' }).click();
    await expect(page.getByText('Archived', { exact: true })).toBeVisible();
    await expect(lifecycle.getByRole('status')).toHaveText('Role archived.');
    expect(await call(page, 'GET', endpoint)).toMatchObject({
      status: 200,
      body: { name: renamed, status: 'archived', archivedAt: expect.any(String), permissions: grants },
    });
    expect(await call(view, 'GET', endpoint)).toMatchObject(forbidden);
    expect(await call(view, 'GET', '/v1/merchant/customers')).toMatchObject(forbidden);
    expect((await call(view, 'POST', '/v1/auth/refresh')).status).toBe(200);
    await view.reload();
    await expect(view.getByRole('main').getByRole('alert')).toContainText(
      'Your account is not allowed to view roles.',
    );
    await expect(view.getByRole('link', { name: 'Roles', exact: true })).toHaveCount(0);

    const replacement = await call(page, 'POST', '/v1/merchant/roles', { name: renamed });
    expect(replacement.status).toBe(201);
    await lifecycle.getByRole('button', { name: 'Restore role' }).click();
    await lifecycle.getByRole('button', { name: 'Confirm restore' }).click();
    await expect(lifecycle.getByRole('alert')).toHaveText(/This name is already used\./);
    expect(await call(page, 'GET', endpoint)).toMatchObject({ status: 200, body: { status: 'archived' } });

    const { roleId: replacementId } = replacement.body as { roleId: string };
    expect(
      (await call(page, 'PATCH', `/v1/merchant/roles/${replacementId}`, { status: 'archived' })).status,
    ).toBe(200);
    await lifecycle.getByRole('button', { name: 'Confirm restore' }).click();
    await expect(lifecycle.getByRole('status')).toHaveText('Role restored.');
    await expect(page.getByText('Active', { exact: true })).toBeVisible();
    expect((await call(view, 'POST', '/v1/auth/refresh')).status).toBe(200);
    await view.reload();
    await expect(heading(view, renamed)).toBeVisible();
    await expect(view.getByRole('link', { name: 'Roles', exact: true })).toBeVisible();
    expect(catalogueRequests).toHaveLength(0);
    expect(await call(view, 'GET', endpoint)).toMatchObject({
      status: 200,
      body: { status: 'active', archivedAt: null, permissions: grants },
    });
    expect((await call(view, 'GET', '/v1/merchant/customers')).status).toBe(200);
  } finally {
    await context.close();
  }
});
