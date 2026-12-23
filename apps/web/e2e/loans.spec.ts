import { expect, test, type Browser, type Page } from '@playwright/test';
import { call, enterSignIn, section, setUpFactor, signIn } from './support/browser';
import { listed, setUp } from './support/business';
import { seed, type Seeded } from './support/demo';
import { API, mailedToken, person } from './support/synthetic';

// The first loan journey in the browser: a product, an application submitted by one person and approved by another, and
// the refusals: a role without the permission, another business, another branch, and approving one's own.

test.use({ actionTimeout: 10_000 });

type Staff = ReturnType<typeof person>;

async function staffMember(
  owner: Page,
  request: Parameters<Parameters<typeof test>[1]>[0]['request'],
  browser: Browser,
  seeded: Seeded,
  permissions: string[],
  branchId?: string,
): Promise<{ page: Page; who: Staff }> {
  const who = person('loans');
  const role = await call(owner, 'POST', '/v1/merchant/roles', { name: `Loans ${who.email.slice(0, 20)}` });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  expect((await call(owner, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions })).status).toBe(
    200,
  );
  const invited = await call(owner, 'POST', '/v1/merchant/invitations', {
    email: who.email,
    kind: 'staff',
    roleId,
  });
  expect(invited.status).toBe(201);
  const joined = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, who.email, 'set-password'), password: who.password },
  });
  expect(joined.status()).toBe(204);
  if (branchId) {
    const members = await listed<{ membershipId: string; email: string }>(owner, '/v1/merchant/members');
    const membershipId = members.find((m) => m.email === who.email)!.membershipId;
    const moved = await call(owner, 'POST', `/v1/merchant/members/${membershipId}/assignment`, {
      roleId,
      branchId,
    });
    expect(moved.status).toBe(200);
  }
  const context = await browser.newContext();
  const page = await context.newPage();
  await enterSignIn(page, who);
  await expect(page.getByRole('heading', { level: 1, name: seeded.business })).toBeVisible();
  return { page, who };
}

test('a loan is applied for by one person and approved by another, with the refusals', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(180_000);
  const seeded = seed();
  await signIn(page, seeded.owner, seeded.business);
  const ids = await setUp(page, seeded.agent.email);
  const created = await call(page, 'POST', '/v1/merchant/customers', {
    branchId: ids.branchId,
    fullName: 'Synthetic Borrower',
    phone: `+23481${String(Date.now()).slice(-8)}`,
  });
  expect(created.status).toBe(201);
  const customerId = (created.body as { customerId: string }).customerId;

  // The owner sets the terms on screen.
  await page.getByRole('link', { name: 'Loans', exact: true }).click();
  const products = section(page, 'Loan products');
  await products.getByLabel('Product name').fill('Market loan');
  await products.getByLabel('Interest for the whole loan (%)').fill('10');
  await products.getByLabel('Number of repayments').fill('4');
  await products.getByLabel('Lowest amount (NGN)').fill('1000');
  await products.getByLabel('Highest amount (NGN)').fill('500000');
  await products.getByRole('button', { name: 'Add product' }).click();
  await expect(products.getByRole('cell', { name: 'Market loan', exact: true })).toBeVisible();

  // A clerk submits; they are not offered a decision and the API refuses one.
  const clerk = await staffMember(page, request, browser, seeded, [
    'merchant.customers.read',
    'merchant.loans.read',
    'merchant.loans.apply',
  ]);
  await clerk.page.goto(`/customers/${customerId}`);
  const loans = section(clerk.page, 'Loans');
  await loans
    .getByLabel('Loan product')
    .selectOption({ label: 'Market loan (NGN 1,000.00 to NGN 500,000.00)' });
  await loans.getByLabel('Amount (NGN)').fill('100,000');
  await loans.getByRole('button', { name: 'Submit application' }).click();
  await expect(loans.getByRole('status')).toContainText('NGN 100,000.00 in 4 repayments');
  await loans.getByRole('link', { name: 'Open' }).click();
  await expect(clerk.page.getByRole('cell', { name: 'NGN 27,500.00' }).first()).toBeVisible();
  await expect(clerk.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const applicationId = clerk.page.url().split('/').pop()!;
  const refused = await call(clerk.page, 'POST', `/v1/merchant/loan-applications/${applicationId}/decision`, {
    decision: 'approved',
  });
  expect(refused.status).toBe(403);

  // The owner approves it on screen.
  await page.goto(`/loans/${applicationId}`);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved (no money handed over)')).toBeVisible();

  // Nobody approves their own: the owner submits one and is told so.
  await page.goto(`/customers/${customerId}`);
  const mine = section(page, 'Loans');
  await mine
    .getByLabel('Loan product')
    .selectOption({ label: 'Market loan (NGN 1,000.00 to NGN 500,000.00)' });
  await mine.getByLabel('Amount (NGN)').fill('2000');
  await mine.getByRole('button', { name: 'Submit application' }).click();
  await expect(mine.getByRole('status')).toContainText('NGN 2,000.00');
  await mine
    .getByRole('row')
    .filter({ hasText: 'Waiting for a decision' })
    .getByRole('link', { name: 'Open' })
    .click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Someone else must approve' })).toBeVisible();

  // Another branch: a staff member restricted to one sees nothing of this customer's.
  const second = await call(page, 'POST', '/v1/merchant/branches', { name: 'Second branch' });
  expect(second.status).toBe(201);
  const elsewhere = await staffMember(
    page,
    request,
    browser,
    seeded,
    ['merchant.loans.read', 'merchant.loans.approve'],
    (second.body as { branchId: string }).branchId,
  );
  await elsewhere.page.goto(`/loans/${applicationId}`);
  await expect(elsewhere.page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await elsewhere.page.goto('/loans');
  await expect(elsewhere.page.getByText('No loan applications yet.')).toBeVisible();

  // Another business reaches none of it.
  const stranger = seed();
  const theirs = await browser.newContext();
  const other = await theirs.newPage();
  await signIn(other, stranger.owner, stranger.business);
  await other.goto(`/loans/${applicationId}`);
  await expect(other.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await other.goto('/loans');
  await expect(other.getByText('No loan applications yet.')).toBeVisible();
  await expect(other.getByRole('cell', { name: 'Market loan', exact: true })).toHaveCount(0);
});
