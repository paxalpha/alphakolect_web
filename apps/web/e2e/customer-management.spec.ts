import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { listed, setUp } from './support/business';
import { quote, sql } from './support/database';
import { seed } from './support/demo';
import { API, mailedToken, person } from './support/synthetic';

test.use({ actionTimeout: 10_000 });

type Customer = {
  customerId: string;
  fullName: string;
  branchId: string;
  agentMembershipId: string | null;
  status: string;
};

test('customer management preserves assignment history and enforces permissions and lifecycle', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const seeded = seed();
  const agent = person('replacement-agent');
  const staff = person('customer-reader');
  const customer = person('customer');
  await signIn(page, seeded.owner, seeded.business);

  const ids = await setUp(page, seeded.agent.email);
  const branch = await call(page, 'POST', '/v1/merchant/branches', { name: 'North office' });
  expect(branch.status).toBe(201);
  const nextBranch = (branch.body as { branchId: string }).branchId;
  const join = async (who: ReturnType<typeof person>, invitation: object) => {
    expect(
      (await call(page, 'POST', '/v1/merchant/invitations', { ...invitation, email: who.email })).status,
    ).toBe(201);
    const setup = await request.post(`${API}/v1/auth/password/setup`, {
      data: { token: await mailedToken(request, who.email, 'set-password'), password: who.password },
    });
    expect(setup.status()).toBe(204);
  };
  await join(agent, { kind: 'agent' });
  const agents = await listed<{ email: string; membershipId: string }>(page, '/v1/merchant/members');
  const nextAgent = agents.find((member) => member.email === agent.email)!.membershipId;
  const create = async (name: string, phone: string, details: object = {}) => {
    const result = await call(page, 'POST', '/v1/merchant/customers', {
      branchId: ids.branchId,
      fullName: name,
      phone,
      ...details,
    });
    expect(result.status).toBe(201);
    return result.body as Customer;
  };
  const startPhone = `+23481${randomInt(10_000_000, 99_999_999)}`;
  const otherPhone = `+23482${randomInt(10_000_000, 99_999_999)}`;
  const finalPhone = `+23483${randomInt(10_000_000, 99_999_999)}`;
  const original = await create(customer.business, startPhone, {
    email: customer.email,
    address: 'First address',
    nickname: 'First nickname',
    agentMembershipId: ids.agentMembershipId,
  });
  await create('Synthetic phone conflict', otherPhone);
  const endpoint = `/v1/merchant/customers/${original.customerId}`;
  const href = `/customers/${original.customerId}`;
  const stored = async () => {
    const result = await call(page, 'GET', endpoint);
    expect(result.status).toBe(200);
    return result.body;
  };

  await page.goto(href);
  const profile = section(page, 'Customer details');
  const assignment = section(page, 'Agent assignment');
  const history = section(page, 'Assignment history');
  await expect(heading(page, original.fullName)).toBeVisible();
  await expect(profile).toContainText(customer.email);
  await expect(profile).toContainText('First address');
  await expect(profile).toContainText('First nickname');
  await expect(history.getByRole('row').filter({ hasText: seeded.agent.email })).toContainText('Current');

  await profile.getByRole('button', { name: 'Edit details' }).click();
  const edit = section(page, 'Edit customer details');
  const name = `${customer.business} updated`;
  await expect(edit.getByLabel('Full name')).toHaveValue(original.fullName);
  await edit.getByLabel('Full name').fill(name);
  await edit.getByLabel('Phone').fill(otherPhone);
  await edit.getByRole('button', { name: 'Save details' }).click();
  await expect(edit.getByRole('alert')).toContainText('Another customer already has this phone number.');
  expect(await stored()).toMatchObject({ fullName: original.fullName, phone: startPhone });

  await edit.getByLabel('Phone').fill(finalPhone);
  await edit.getByLabel('Email (optional)').clear();
  await edit.getByLabel('Nickname (optional)').clear();
  await edit.getByLabel('Address (optional)').fill('Updated address');
  await edit.getByRole('combobox', { name: 'Branch', exact: true }).selectOption(nextBranch);
  await edit.getByRole('button', { name: 'Save details' }).click();
  await expect(heading(page, name)).toBeVisible();
  await expect(profile).toContainText('North office');
  await expect(profile.getByRole('status')).toContainText('Customer details saved.');
  expect(await stored()).toMatchObject({
    fullName: name,
    phone: finalPhone,
    email: null,
    nickname: null,
    address: 'Updated address',
    branchId: nextBranch,
    agentMembershipId: ids.agentMembershipId,
  });

  await assignment.getByRole('button', { name: 'Change agent assignment' }).click();
  await assignment
    .getByRole('combobox', { name: 'New agent assignment', exact: true })
    .selectOption(nextAgent);
  await assignment.getByRole('button', { name: 'Save assignment' }).click();
  await expect(assignment.getByRole('status')).toContainText('Agent assignment saved.');
  await expect(history.getByRole('row').filter({ hasText: agent.email })).toContainText('Current');
  await expect(history.getByRole('row').filter({ hasText: seeded.agent.email })).not.toContainText('Current');
  expect(await stored()).toMatchObject({ agentMembershipId: nextAgent });

  const role = await call(page, 'POST', '/v1/merchant/roles', { name: 'Customer reader' });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  const grants = async (permissions: string[]) =>
    expect(
      (await call(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions })).status,
    ).toBe(200);
  await grants(['merchant.customers.read']);
  await join(staff, { kind: 'staff', roleId, branchId: nextBranch });

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const theirs = await context.newPage();
    await signIn(theirs, staff, seeded.business);
    await theirs.goto(href);
    await expect(heading(theirs, name)).toBeVisible();
    await expect(
      theirs.getByRole('button', {
        name: /Edit details|Change agent assignment|Deactivate customer|Remove personal details/,
      }),
    ).toHaveCount(0);
    expect((await call(theirs, 'PATCH', endpoint, { fullName: 'Refused change' })).status).toBe(403);
    expect((await call(theirs, 'PUT', `${endpoint}/agent`, { agentMembershipId: null })).status).toBe(403);

    // Assignment permission is independent of profile editing and access to the member directory.
    await grants(['merchant.customers.read', 'merchant.customers.assign']);
    await theirs.reload();
    const theirsAssignment = section(theirs, 'Agent assignment');
    await theirsAssignment.getByRole('button', { name: 'Change agent assignment' }).click();
    await expect(theirsAssignment).toContainText('Viewing available agents requires membership read access.');
    await theirsAssignment.getByRole('combobox', { name: 'New agent assignment' }).selectOption('unassigned');
    await theirsAssignment.getByRole('button', { name: 'Save assignment' }).click();
    await expect(theirsAssignment.getByRole('status')).toContainText('Agent assignment removed.');
    await expect(section(theirs, 'Assignment history').getByText('Current', { exact: true })).toHaveCount(0);
    expect(await stored()).toMatchObject({ agentMembershipId: null });
  } finally {
    await context.close();
  }

  await page.reload();
  const lifecycle = section(page, 'Customer lifecycle');
  await lifecycle.getByRole('button', { name: 'Deactivate customer', exact: true }).click();
  await lifecycle.getByRole('button', { name: 'Confirm deactivation' }).click();
  await expect(lifecycle.getByRole('status')).toContainText('Customer deactivated.');
  await expect(assignment.getByRole('button', { name: 'Change agent assignment' })).toHaveCount(0);
  expect(await stored()).toMatchObject({ status: 'deactivated' });

  // The list can be narrowed to the deactivated, and a customer added on screen keeps every field typed.
  await page.goto('/customers');
  await page.getByLabel('Status').selectOption('deactivated');
  await expect(page.getByRole('link', { name })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Synthetic phone conflict' })).toHaveCount(0);
  await page.goto('/customers/new');
  const added = person('added-customer');
  await page.getByLabel('Full name').fill('Synthetic typed in');
  await page.getByLabel('Phone').fill(`+23484${randomInt(10_000_000, 99_999_999)}`);
  await page.getByLabel('Email (optional)').fill(added.email);
  await page.getByLabel('Nickname (optional)').fill('Typed');
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(heading(page, 'Synthetic typed in')).toBeVisible();
  await expect(profile).toContainText(added.email);
  await expect(profile).toContainText('Typed');
  await page.goto(href);

  await lifecycle.getByRole('button', { name: 'Reactivate customer', exact: true }).click();
  await lifecycle.getByRole('button', { name: 'Confirm reactivation' }).click();
  await expect(assignment.getByRole('button', { name: 'Change agent assignment' })).toBeVisible();
  expect(await stored()).toMatchObject({ status: 'active' });

  await lifecycle.getByRole('button', { name: 'Remove personal details', exact: true }).click();
  const remove = lifecycle.getByRole('button', { name: 'Permanently remove details' });
  await expect(remove).toBeDisabled();
  await lifecycle.getByLabel('Type REMOVE to confirm').fill('REMOVE');
  await remove.click();
  await expect(heading(page, 'Removed customer')).toBeVisible();
  await expect(lifecycle.getByRole('status')).toContainText('Personal details removed.');
  await expect(profile).toContainText(
    'Details removed on this server. Not final yet: there is no record of it outside this server so far.',
  );
  // The operator's script marks it once the off-machine store has confirmed the write.
  sql(`SELECT customers.mark_removals_recorded(ARRAY[${quote(customer.customerId)}]::uuid[], now());`);
  await page.reload();
  await expect(profile).toContainText('Removal recorded outside this server.');
  await expect(profile).not.toContainText('Not final yet');
  await expect(profile).not.toContainText(finalPhone);
  await expect(profile).not.toContainText('Updated address');
  await expect(profile.getByRole('button', { name: 'Edit details' })).toHaveCount(0);
  expect(await stored()).toMatchObject({
    status: 'anonymised',
    fullName: 'Removed customer',
    phone: null,
    email: null,
    nickname: null,
    address: null,
  });
});
