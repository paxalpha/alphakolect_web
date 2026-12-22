import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, section, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { agentSession, seed } from './support/demo';
import { API, mailedToken, person } from './support/synthetic';

type Package = {
  packageId: string;
  name: string;
  kind: 'fixed' | 'flexible';
  amount: { amountMinor: string };
  feeRule: 'first_contribution' | 'percentage';
  feeRateBp: number | null;
  status: 'active' | 'archived';
};

test.use({ actionTimeout: 10_000 });

test('package managers configure new terms, rename, archive and restore while preserving enrolments', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const business = seed();
  await signIn(page, business.owner, business.business);
  const ids = await setUp(page, business.agent.email);
  const enrolled = await enrolledCustomer(page, ids);
  const allPackages = () => listed<Package>(page, '/v1/merchant/packages');
  const original = async () => (await allPackages()).find((item) => item.packageId === ids.packageId);

  await page.getByRole('link', { name: 'Set up', exact: true }).click();
  const packages = section(page, 'Savings packages');
  const show = packages.getByRole('combobox', { name: 'Show savings packages', exact: true });
  const row = (name: string) =>
    packages.getByRole('row').filter({
      has: page.getByRole('cell', { name, exact: true }),
    });
  const initial = row(business.packageName);
  await expect(initial).toContainText('1% of each collection');
  await initial.getByRole('button', { name: 'Rename', exact: true }).click();
  const rename = section(page, 'Rename package');
  const renamed = 'Counter savings';
  await rename.getByLabel('Package name').fill(renamed);
  await rename.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(row(renamed)).toBeVisible();
  expect(await original()).toMatchObject({
    name: renamed,
    amount: { amountMinor: '50000' },
    kind: 'flexible',
    feeRule: 'percentage',
    feeRateBp: 100,
  });

  await row(renamed).getByRole('button', { name: 'Create from package' }).click();
  const copy = section(page, `Create from ${renamed}`);
  await expect(copy.getByLabel('Name of a new package')).toBeEmpty();
  await expect(copy.getByLabel('Amount, or minimum (NGN)')).toHaveValue('500.00');
  const rate = copy.getByRole('combobox', { name: 'Fee rate', exact: true });
  await expect(rate).toHaveValue('100');
  await copy.getByLabel('Name of a new package').fill('Fixed savings v2');
  await copy.getByRole('combobox', { name: 'Kind', exact: true }).selectOption('fixed');
  await copy.getByLabel('Amount, or minimum (NGN)').fill('1,200.50');
  await rate.selectOption('custom');
  await copy.getByLabel('Custom fee (%)').fill('100.01');
  await copy.getByRole('button', { name: 'Add the package' }).click();
  await expect(copy.getByRole('alert')).toContainText('Enter a fee rate from 0.01% to 100%');
  await copy.getByLabel('Custom fee (%)').fill('2.37');
  await copy.getByRole('button', { name: 'Add the package' }).click();
  await expect(row('Fixed savings v2')).toContainText('2.37% of each collection');
  expect((await allPackages()).find((item) => item.name === 'Fixed savings v2')).toMatchObject({
    kind: 'fixed',
    amount: { amountMinor: '120050' },
    feeRule: 'percentage',
    feeRateBp: 237,
  });
  expect(await original()).toMatchObject({ feeRateBp: 100, amount: { amountMinor: '50000' } });
  expect(
    (await call(page, 'PATCH', `/v1/merchant/packages/${ids.packageId}`, { feeRateBp: 237 })).status,
  ).toBe(400);

  const capForm = section(page, 'Add a savings package');
  const atCap = 'Savings fee at the cap';
  await capForm.getByLabel('Name of a new package').fill(atCap);
  await capForm.getByLabel('Amount, or minimum (NGN)').fill('500');
  await capForm.getByRole('combobox', { name: 'The fee is', exact: true }).selectOption('percentage');
  await capForm.getByRole('combobox', { name: 'Fee rate', exact: true }).selectOption('custom');
  await capForm.getByLabel('Custom fee (%)').fill('100.00');
  await capForm.getByRole('button', { name: 'Add the package' }).click();
  await expect(row(atCap)).toContainText('100% of each collection');
  expect((await allPackages()).find((item) => item.name === atCap)).toMatchObject({
    feeRule: 'percentage',
    feeRateBp: 10_000,
  });
  const aboveCap = 'Savings fee above the cap';
  const refusedRate = await call(page, 'POST', '/v1/merchant/packages', {
    name: aboveCap,
    kind: 'flexible',
    amountMinor: '50000',
    feeRule: 'percentage',
    feeRateBp: 10_001,
  });
  expect(refusedRate.status).toBe(400);
  expect(refusedRate.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  expect((await allPackages()).some((item) => item.name === aboveCap)).toBe(false);

  await row(renamed).getByRole('button', { name: 'Archive', exact: true }).click();
  await section(page, 'Archive package').getByRole('button', { name: 'Confirm archive' }).click();
  await expect(row(renamed).getByRole('cell', { name: 'Archived', exact: true })).toBeVisible();
  await show.selectOption('archived');
  await expect(row('Fixed savings v2')).toHaveCount(0);
  await expect(row(renamed)).toBeVisible();

  await page.goto(`/customers/${enrolled.customerId}`);
  await expect(section(page, 'Savings')).toContainText(renamed);
  const options = section(page, 'Enrolment').getByRole('combobox', { name: 'Savings package' });
  await expect(options.locator('option').filter({ hasText: 'Fixed savings v2' })).toHaveCount(1);
  await expect(options.locator('option').filter({ hasText: renamed })).toHaveCount(0);

  await page.goto('/setup');
  const add = section(page, 'Add a savings package');
  await add.getByLabel('Name of a new package').fill(renamed);
  await add.getByLabel('Amount, or minimum (NGN)').fill('600');
  const feeRule = add.getByRole('combobox', { name: 'The fee is', exact: true });
  await feeRule.selectOption('percentage');
  await add.getByRole('combobox', { name: 'Fee rate', exact: true }).selectOption('500');
  await feeRule.selectOption('first_contribution');
  await expect(add.getByRole('combobox', { name: 'Fee rate', exact: true })).toHaveCount(0);
  await add.getByRole('button', { name: 'Add the package' }).click();
  await expect(packages.getByRole('status')).toContainText(`Package ${renamed} added`);
  const replacement = (await allPackages()).find((item) => item.name === renamed && item.status === 'active');
  expect(replacement).toMatchObject({
    amount: { amountMinor: '60000' },
    feeRule: 'first_contribution',
    feeRateBp: null,
  });
  expect(replacement?.packageId).not.toBe(ids.packageId);

  // This amount is below the replacement's minimum. The archived original still governs the existing enrolment.
  const agent = await agentSession(request, business.agent);
  const recorded = await agent.collect(enrolled.customerId, '50000', randomUUID());
  expect(recorded.status).toBe(201);
  const remittance = await call(page, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: ids.agentMembershipId,
    collectionIds: [recorded.collectionId],
    cashMinor: '50000',
  });
  expect(remittance.status).toBe(201);
  expect(remittance.body).toMatchObject({ cash: { amountMinor: '50000' }, feeTotal: { amountMinor: '500' } });
  const savings = await call(page, 'GET', `/v1/merchant/customers/${enrolled.customerId}/savings`);
  expect(savings.status).toBe(200);
  expect(savings.body).toMatchObject({
    packageId: ids.packageId,
    nextPackageId: null,
    savings: { amountMinor: '49500' },
  });
  const history = await listed(page, `/v1/merchant/collections?customerId=${enrolled.customerId}`);
  expect(history).toMatchObject([
    {
      collectionId: recorded.collectionId,
      packageId: ids.packageId,
      status: 'approved',
      fee: { amountMinor: '500' },
    },
  ]);

  await show.selectOption('archived');
  await row(renamed).getByRole('button', { name: 'Restore', exact: true }).click();
  const restore = section(page, 'Restore package');
  await restore.getByRole('button', { name: 'Confirm restore' }).click();
  await expect(packages.getByRole('alert')).toContainText('This name is already used.');
  await restore.getByRole('button', { name: 'Cancel' }).click();
  await row(renamed).getByRole('button', { name: 'Rename', exact: true }).click();
  const restored = 'Counter savings 2026';
  await rename.getByLabel('Package name').fill(restored);
  await rename.getByRole('button', { name: 'Save name', exact: true }).click();
  await row(restored).getByRole('button', { name: 'Restore', exact: true }).click();
  await restore.getByRole('button', { name: 'Confirm restore' }).click();
  await expect(row(restored)).toHaveCount(0);
  await show.selectOption('active');
  await expect(row(restored).getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
  expect(await original()).toMatchObject({ name: restored, status: 'active', feeRateBp: 100 });

  const reader = person('savings-reader');
  const role = await call(page, 'POST', '/v1/merchant/roles', { name: 'Savings reader' });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  expect(
    (
      await call(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, {
        permissions: ['merchant.savings.read'],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call(page, 'POST', '/v1/merchant/invitations', {
        kind: 'staff',
        roleId,
        email: reader.email,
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
    await signIn(view, reader, business.business);
    await view.goto('/setup');
    const readOnly = section(view, 'Savings packages');
    await expect(readOnly.getByText(restored, { exact: true })).toBeVisible();
    await expect(
      readOnly.getByRole('button', { name: /Rename|Archive|Restore|Create from package|Add the package/ }),
    ).toHaveCount(0);
    expect(
      (await call(view, 'PATCH', `/v1/merchant/packages/${ids.packageId}`, { status: 'archived' })).status,
    ).toBe(403);
  } finally {
    await context.close();
  }
});
