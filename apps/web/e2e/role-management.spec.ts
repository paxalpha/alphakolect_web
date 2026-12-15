import { expect, test } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { call, heading, section, signIn } from './support/browser';
import { listed } from './support/business';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

test('the owner manages a role and staff can only read it', async ({ page, request, browser }) => {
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
    await expect(view.getByRole('button', { name: 'Add the role' })).toHaveCount(0);
    await view.goto(href);
    await expect(heading(view, name)).toBeVisible();
    await expect(section(view, 'Role permissions')).toContainText(rolesReadDescription);
    await expect(
      view.getByRole('button', { name: /Rename role|Archive role|Restore role|Edit permissions/ }),
    ).toHaveCount(0);
    const forbidden = { status: 403, body: { error: { code: 'FORBIDDEN' } } };
    expect(await call(view, 'PATCH', endpoint, { status: 'archived' })).toMatchObject(forbidden);
    expect(await call(view, 'PUT', `${endpoint}/permissions`, { permissions: [] })).toMatchObject(forbidden);
  } finally {
    await context.close();
  }
});
