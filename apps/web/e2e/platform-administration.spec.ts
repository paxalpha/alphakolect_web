import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { call, section, setUpFactor, signIn, type Factor } from './support/browser';
import { billOverdue, billUnwarned, endTrial } from './support/clock';
import { releaseRelay, sql, startRelay, startScheduler } from './support/database';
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

const admin = { ...person('platform-admin'), email: 'platform-e2e@example.test' };
// The one bootstrapped administrator's second factor, set up by the first journey and used again by the billing one.
let adminFactor: Factor;

test('platform admins manage businesses and audit history while read grants and merchant sessions stay isolated', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const tenant = await newBusiness(request, 'platform-tenant');
  const other = await newBusiness(request, 'platform-other');
  await setPassword(request, admin);

  const tenantContext = await browser.newContext();
  const tenantPage = await tenantContext.newPage();
  await signIn(tenantPage, tenant, tenant.business);
  await tenantPage.goto('/platform/audit');
  await expect(tenantPage.getByRole('main').getByRole('alert')).toContainText(
    'A platform team session is required',
  );
  expect((await call(tenantPage, 'GET', '/v1/platform/merchants')).status).toBe(403);
  await tenantPage.goto('/platform/staff');
  await expect(tenantPage.getByRole('main').getByRole('alert')).toContainText(
    'A platform team session is required',
  );
  expect((await call(tenantPage, 'GET', '/v1/platform/staff')).status).toBe(403);
  expect((await call(tenantPage, 'GET', '/v1/platform/staff/permission-catalogue')).status).toBe(403);

  await page.setViewportSize({ width: 390, height: 844 });
  const factor = await signInToPlatform(page, admin);
  adminFactor = factor;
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
  const earlier = person('platform-earlier-staff');
  expect(
    (await call(page, 'POST', '/v1/platform/staff', { email: earlier.email, role: 'finance' })).status,
  ).toBe(201);
  await page.route(/\/v1\/platform\/staff(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const url = new URL(route.request().url());
    url.searchParams.set('limit', '1');
    await route.continue({ url: url.href });
  });
  await page.getByRole('link', { name: 'Platform staff' }).click();
  const add = section(page, 'Add platform staff');
  await add.getByLabel('Email').fill(staff.email);
  const creation = page.waitForResponse(
    (res) => res.url().endsWith('/v1/platform/staff') && res.request().method() === 'POST',
  );
  await add.getByRole('button', { name: 'Add staff member' }).click();
  const created = await creation;
  expect(created.status()).toBe(201);
  const id = ((await created.json()) as { platformMembershipId: string }).platformMembershipId;
  const grantPath = `/v1/platform/staff/${id}/permissions`;
  const staffRow = page
    .getByRole('table', { name: 'Platform staff' })
    .getByRole('row')
    .filter({ hasText: staff.email });
  await expect(staffRow).toContainText('No permissions');
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByRole('rowheader', { name: earlier.email })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(staffRow).toBeVisible();
  const grant = async (permissions: string[]) =>
    expect((await call(page, 'PUT', grantPath, { permissions })).status).toBe(200);
  await grant(['platform.merchants.read', 'platform.payments.read']);
  await setPassword(request, staff);
  const staffContext = await browser.newContext();
  const staffPage = await staffContext.newPage();
  await signInToPlatform(staffPage, staff);
  await staffPage.goto('/platform/staff');
  await expect(staffPage.getByRole('main').getByRole('alert')).toContainText('cannot manage platform staff');
  expect((await call(staffPage, 'PUT', grantPath, { permissions: ['platform.audit.read'] })).status).toBe(
    403,
  );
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
  expect((await call(staffPage, 'GET', '/v1/platform/staff/permission-catalogue')).status).toBe(403);
  await page.reload();
  await staffRow.getByRole('button', { name: 'Edit permissions' }).click();
  const editor = staffRow.getByRole('region', { name: `Edit permissions for ${staff.email}` });
  const merchantsRead = editor.getByRole('checkbox', { name: /platform\.merchants\.read/ });
  const auditRead = editor.getByRole('checkbox', { name: /platform\.audit\.read/ });
  await expect(merchantsRead).toBeChecked();
  await expect(editor.getByRole('checkbox', { name: /platform\.payments\.read/ })).toHaveCount(0);
  await expect(editor.getByText('platform.payments.read', { exact: true })).toBeVisible();
  await merchantsRead.uncheck();
  await auditRead.check();
  await editor.getByRole('button', { name: 'Review permission changes' }).click();
  await expect(editor).toContainText('Add: platform.audit.read');
  await expect(editor).toContainText('Remove: platform.merchants.read');
  await grant(['platform.payments.read']);
  await editor.getByRole('button', { name: 'Confirm permission replacement' }).click();
  await expect(staffRow.getByRole('status')).toContainText('Review them before making another change');
  await expect(staffRow.getByText('platform.audit.read', { exact: true })).toHaveCount(0);

  await staffRow.getByRole('button', { name: 'Edit permissions' }).click();
  await auditRead.check();
  await editor.getByRole('button', { name: 'Review permission changes' }).click();
  const update = /\/v1\/platform\/staff\/[^/]+\/permissions\/editor$/;
  await page.route(update, async (route) => {
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    await route.abort();
  });
  try {
    await editor.getByRole('button', { name: 'Confirm permission replacement' }).click();
    await expect(staffRow.getByRole('status')).toContainText('Current permissions loaded');
  } finally {
    await page.unroute(update);
  }
  await expect(staffRow).toContainText('platform.audit.read');
  await expect(staffRow).toContainText('platform.payments.read');
  await staffPage.goto('/platform/merchants');
  await expect(staffPage.getByRole('main').getByRole('alert')).toContainText(
    'cannot view platform businesses',
  );
  expect((await call(staffPage, 'GET', '/v1/platform/merchants')).status).toBe(403);
  await staffPage.getByRole('link', { name: 'Platform audit' }).click();
  await expect(staffPage.getByRole('table', { name: 'Platform audit history' })).toBeVisible();

  await page.reload();
  await expect(staffRow).toContainText('platform.audit.read');
  await expect(staffRow.getByText('platform.merchants.read')).toHaveCount(0);
  await staffRow.getByRole('button', { name: 'Deactivate staff member', exact: true }).click();
  await staffRow.getByRole('button', { name: 'Confirm deactivate staff member' }).click();
  await expect(staffRow.getByRole('cell', { name: 'deactivated', exact: true })).toBeVisible();
  expect((await call(staffPage, 'GET', '/v1/auth/session')).status).toBe(401);
  await staffRow.getByRole('button', { name: 'Reactivate staff member', exact: true }).click();
  await staffRow.getByRole('button', { name: 'Confirm reactivate staff member' }).click();
  await expect(staffRow.getByRole('cell', { name: 'active', exact: true })).toBeVisible();
  await expect(staffRow).toContainText('No permissions');
  await page.getByRole('link', { name: 'Platform audit' }).click();
  const audit = page.getByRole('table', { name: 'Platform audit history' });
  for (const event of [
    'platform.staff_created',
    'platform.grants_set',
    'platform.grants_edited',
    'platform.staff_deactivated',
    'platform.staff_reactivated',
  ]) {
    await page.getByLabel('Event identifier').fill(event);
    await page.getByRole('button', { name: 'Show activity' }).click();
    const eventRow = audit
      .getByRole('row')
      .filter({ hasText: event })
      .filter({ has: page.getByRole('cell', { name: 'success', exact: true }) })
      .first();
    await eventRow.getByText('Event details', { exact: true }).click();
    await expect(eventRow).toContainText(id);
  }
  await staffContext.close();
  await tenantContext.close();
});

/** Run the scheduler and relay until this person has a notice with this title, then hold the relay again. */
async function noticeArrives(page: Page, path: string, title: string) {
  releaseRelay();
  const workers = [startRelay(), startScheduler()];
  try {
    await expect(async () => {
      sql(`UPDATE jobs.schedules SET next_run_at = now() WHERE task = 'billing.queue_notices';`);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 2, name: title }).first()).toBeVisible({
        timeout: 3_000,
      });
    }).toPass({ timeout: 60_000 });
  } finally {
    workers.forEach((stop) => stop());
    sql(`SELECT jobs.relay_hold('browser journey finished');`);
  }
}

test('billing: an invoice is paid by hand and confirmed; an overdue one restricts until it is', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(300_000);
  const tenant = await newBusiness(request, 'billing-tenant');
  const other = await newBusiness(request, 'billing-other');
  // Its free 90 days are over (the only way a browser test can reach a billing date).
  endTrial(tenant.email);

  const tenantContext = await browser.newContext();
  const tenantPage = await tenantContext.newPage();
  await signIn(tenantPage, tenant, tenant.business);
  await tenantPage.getByRole('link', { name: 'Subscription' }).click();
  await expect(tenantPage.getByText('Your subscription has not been started yet.')).toBeVisible();

  await page.goto('/platform/login');
  await page.getByLabel('Email').fill(admin.email);
  await page.getByLabel('Password').fill(admin.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/platform\/login\/code$/);
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await page.getByLabel('Recovery code', { exact: true }).fill(adminFactor.recoveryCodes[1]!);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/platform$/);
  await page.getByRole('link', { name: 'Businesses' }).click();
  await page.getByRole('button', { name: `View ${tenant.business}` }).click();
  const billing = section(page, 'Business billing');
  await billing.getByRole('button', { name: 'Start subscription' }).click();
  await expect(billing.getByRole('status')).toHaveText('The subscription was started.');
  await billing.getByRole('button', { name: 'Start subscription' }).click();
  await expect(billing.getByRole('alert')).toContainText('This already exists.');
  // A price of its own, for when it has 21 or more agents. Nothing is not a price.
  const custom = billing.getByRole('form', { name: 'Custom price' });
  await custom.getByLabel('Monthly price for 21 or more agents (NGN)').fill('0');
  await custom.getByRole('button', { name: 'Set custom price' }).click();
  await expect(billing.getByRole('alert')).toContainText('Enter the price in naira');
  await custom.getByLabel('Monthly price for 21 or more agents (NGN)').fill('90,000');
  await custom.getByRole('button', { name: 'Set custom price' }).click();
  await expect(billing.getByRole('status')).toHaveText('The custom price was set.');

  // Where to pay: nothing is set, and the business is told so plainly.
  const whereToPay = section(tenantPage, 'Where to pay');
  await expect(whereToPay).toContainText('AlphaKolect has not set a payment account yet.');
  await page.getByRole('link', { name: 'Billing' }).click();
  await expect(
    page
      .getByRole('table', { name: 'Business subscriptions' })
      .getByRole('row')
      .filter({ hasText: tenant.business }),
  ).toContainText('NGN 90,000.00');
  const payee = page.getByRole('form', { name: 'Payment account' });
  await payee.getByLabel('Account name').fill('Synthetic AlphaKolect');
  await payee.getByLabel('Bank').fill('Synthetic Bank');
  await payee.getByLabel('Account number').fill('0123456789');
  await payee.getByLabel('Instructions (optional)').fill('Quote your business name.');
  await payee.getByRole('button', { name: 'Propose this account' }).click();
  const settings = section(page, 'Where businesses pay');
  await expect(settings.getByRole('status')).toHaveText('Proposed. Somebody else must confirm it.');
  // One person alone changes nothing: the business still sees no account.
  await expect(settings).toContainText('You proposed it: somebody else must confirm it.');
  await tenantPage.reload();
  await expect(whereToPay).toContainText('AlphaKolect has not set a payment account yet.');
  const clerk = person('billing-clerk');
  const hired = await call(page, 'POST', '/v1/platform/staff', { email: clerk.email, role: 'support' });
  expect(hired.status).toBe(201);
  const clerkGrants = `/v1/platform/staff/${(hired.body as { platformMembershipId: string }).platformMembershipId}/permissions`;
  await setPassword(request, clerk);
  const mayConfirm = await call(page, 'PUT', clerkGrants, {
    permissions: ['platform.billing.read', 'platform.billing.account'],
  });
  expect(mayConfirm.status).toBe(200);
  const clerkContext = await browser.newContext();
  const clerkPage = await clerkContext.newPage();
  await signInToPlatform(clerkPage, clerk);
  await clerkPage.goto('/platform/billing');
  await section(clerkPage, 'Where businesses pay')
    .getByRole('button', { name: 'Confirm this account' })
    .click();
  await expect(section(clerkPage, 'Where businesses pay').getByRole('status')).toHaveText(
    'Confirmed. Businesses see this account now.',
  );
  await tenantPage.reload();
  await expect(whereToPay).toContainText('0123456789');
  await expect(whereToPay).toContainText('Quote your business name.');
  // The clerk loses the grant again, for what follows.
  expect((await call(page, 'PUT', clerkGrants, { permissions: [] })).status).toBe(200);
  await page.reload();
  // Only the team, with its own permission, says where to pay.
  expect(
    (
      await call(tenantPage, 'POST', '/v1/platform/billing/payment-account/proposals', {
        accountName: 'Someone else',
        bankName: 'Synthetic Bank',
        accountNumber: '1111111111',
        instructions: '',
      })
    ).status,
  ).toBe(403);
  const invoiceRow = page
    .getByRole('table', { name: 'Platform invoices' })
    .getByRole('row')
    .filter({ hasText: tenant.business });
  // Automatic issuing is off until the team switches it on; then the scheduler issues what is due.
  const issuing = section(page, 'Issue invoices');
  await expect(issuing).toContainText('Automatic issuing is off.');
  await issuing.getByRole('button', { name: 'Turn automatic issuing on' }).click();
  await expect(issuing).toContainText('Automatic issuing is on.');
  const scheduler = startScheduler();
  try {
    await expect(async () => {
      sql(`UPDATE jobs.schedules SET next_run_at = now() WHERE task = 'billing.issue_due';`);
      await page.reload();
      await expect(invoiceRow).toHaveCount(1, { timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
  } finally {
    scheduler();
  }
  await issuing.getByRole('button', { name: 'Turn automatic issuing off' }).click();
  await expect(issuing).toContainText('Automatic issuing is off.');
  // The button stays, and issues nothing twice.
  await issuing.getByRole('button', { name: 'Issue invoices due' }).click();
  await expect(issuing.getByRole('status').filter({ hasText: 'Invoices issued:' })).toBeVisible();
  await expect(invoiceRow).toContainText('NGN 5,000.00');
  await expect(invoiceRow).toContainText('To be paid');

  await tenantPage.reload();
  const summary = section(tenantPage, 'Subscription summary');
  await expect(summary).toContainText('Active');
  await expect(summary).toContainText('NGN 5,000.00');
  const mine = tenantPage.getByRole('table', { name: 'Your invoices' });
  await expect(mine.getByRole('row')).toHaveCount(2);
  await expect(mine).toContainText('To be paid');
  // There is no last day to pay until the owner has been told, so no restriction can follow.
  await expect(mine).toContainText('Not set yet');
  await expect(invoiceRow).toContainText('Not set: not yet shown to the owner');
  // The scheduler queues the notice and the relay delivers it; the sweep then keeps that it was shown.
  releaseRelay();
  const workers = [startRelay(), startScheduler()];
  try {
    await expect(async () => {
      sql(`UPDATE jobs.schedules SET next_run_at = now() WHERE task = 'billing.queue_notices';`);
      await tenantPage.reload();
      await expect(mine).not.toContainText('Not set yet', { timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
  } finally {
    workers.forEach((stop) => stop());
    sql(`SELECT jobs.relay_hold('browser journey finished');`);
  }
  await page.reload();
  await expect(invoiceRow).not.toContainText('Not set');
  await tenantPage.goto('/notifications');
  await expect(tenantPage.getByText('A subscription invoice is due')).toBeVisible();
  await tenantPage.getByRole('link', { name: 'Subscription' }).click();
  // The business cannot reach the team's billing.
  expect((await call(tenantPage, 'GET', '/v1/platform/billing/invoices')).status).toBe(403);
  expect((await call(tenantPage, 'POST', '/v1/platform/billing/invoices/issue')).status).toBe(403);

  // The business reports its payment: nothing is paid until somebody else confirms it.
  const report = tenantPage.getByRole('form', { name: /^Payment for / });
  await expect(report).toContainText('Pay to 0123456789, Synthetic Bank, Synthetic AlphaKolect.');
  await report.getByLabel('Bank reference or receipt number').fill(`E2E-${Date.now()}`);
  await report.getByRole('button', { name: 'Report this payment' }).click();
  const reported = tenantPage.getByRole('table', { name: 'Your payments' });
  await expect(report).toContainText(
    'The invoice is not paid until AlphaKolect’s team confirms this payment.',
  );
  await expect(reported).toContainText('Waiting for AlphaKolect’s team to confirm');
  await expect(mine).toContainText('To be paid');
  // The business sees what its next bill would be, and the team is told a payment is waiting.
  await expect(section(tenantPage, 'What you will be charged')).toContainText('NGN 5,000.00');
  await noticeArrives(page, '/platform/notifications', 'A payment is waiting');
  await page.goto('/platform/billing');
  await page.reload();
  const claim = page
    .getByRole('table', { name: 'Platform payments' })
    .getByRole('row')
    .filter({ hasText: tenant.business });
  // The team refuses it, saying why; the business reads why and reports again.
  await claim.getByLabel('Why not').fill('Synthetic: no such receipt');
  await claim.getByRole('button', { name: 'Reject' }).click();
  await expect(claim).toContainText('Rejected: Synthetic: no such receipt');
  await expect(invoiceRow).toContainText('To be paid');
  await tenantPage.reload();
  await expect(reported).toContainText('Rejected: Synthetic: no such receipt');
  await expect(mine).toContainText('To be paid');
  await report.getByLabel('Bank reference or receipt number').fill(`E2E-again-${Date.now()}`);
  await report.getByRole('button', { name: 'Report this payment' }).click();
  await expect(reported).toContainText('Waiting for AlphaKolect’s team to confirm');
  await page.reload();
  const second = claim.filter({ has: page.getByRole('button', { name: 'Confirm' }) });
  await second.getByRole('button', { name: 'Confirm' }).click();
  await expect(claim.filter({ hasText: 'Confirmed' })).toHaveCount(1);
  await expect(invoiceRow).toContainText('Paid');
  await tenantPage.reload();
  await expect(mine).toContainText('Paid');
  await expect(reported).toContainText('Confirmed');
  await expect(summary).toContainText('NGN 0.00');
  await noticeArrives(tenantPage, '/notifications', 'Your payment was confirmed');
  await tenantPage.goto('/subscription');
  // The invoice has a number, shows its state, and opens as a document with its receipt.
  await mine.getByRole('link', { name: /^\d{6,}$/ }).click();
  await expect(tenantPage.getByRole('heading', { level: 1, name: /^Invoice \d{6,}$/ })).toBeVisible();
  await expect(tenantPage.getByRole('main')).toContainText('Paid');
  await expect(tenantPage.getByRole('region', { name: 'Receipt' })).toBeVisible();
  const printed = new URL(tenantPage.url()).pathname.split('/').at(-1)!;
  // Printed, the invoice leaves the navigation out; no other page is changed for print.
  const sections = tenantPage.getByRole('navigation', { name: 'Sections' });
  await tenantPage.emulateMedia({ media: 'print' });
  await expect(sections).toBeHidden();
  await tenantPage.goto('/subscription');
  await expect(summary).toBeVisible();
  await expect(sections).toBeVisible();
  await tenantPage.emulateMedia({ media: null });

  // A price that starts later is listed with its date; what is owed today does not change.
  const later = new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10);
  const price = page.getByRole('form', { name: 'Set a new price' });
  await price.getByLabel('Fewest agents').fill('1');
  await price.getByLabel('Most agents').fill('20');
  await price.getByLabel('Monthly price (NGN)').fill('6,000');
  await price.getByLabel(/Starts on/).fill(later);
  await price.getByRole('button', { name: 'Set new price' }).click();
  await expect(price.getByRole('status')).toHaveText('The new price was set.');
  await expect(
    page.getByRole('table', { name: 'Monthly prices' }).getByRole('row').filter({ hasText: later }),
  ).toContainText('NGN 6,000.00');

  // An invoice left unpaid past its due date restricts the business: signing in lands on what it owes.
  billOverdue(tenant.email);
  await tenantPage.goto('/dashboard');
  await expect(tenantPage).toHaveURL(/\/subscription$/);
  const notice = tenantPage.getByRole('region', { name: 'Payment overdue' });
  await expect(notice).toContainText('You owe NGN 5,000.00');
  await expect(summary).toContainText('Suspended');
  // Its records are still read; a change is refused.
  expect((await call(tenantPage, 'GET', '/v1/merchant/customers')).status).toBe(200);
  const refused = await call(tenantPage, 'POST', '/v1/merchant/branches', { name: 'Second branch' });
  expect(refused.status).toBe(402);
  expect(refused.body.error.code).toBe('SUBSCRIPTION_SUSPENDED');

  // It can still reach AlphaKolect: a ticket is opened, read and replied to.
  await tenantPage
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Support', exact: true })
    .click();
  await tenantPage.getByLabel('Subject').fill('Restricted and asking');
  await tenantPage.getByLabel('Message').fill('Synthetic words.');
  await tenantPage.getByRole('button', { name: 'Send ticket' }).click();
  await expect(tenantPage.getByRole('status').filter({ hasText: 'Your ticket was sent.' })).toBeVisible();
  await tenantPage.getByRole('link', { name: 'Restricted and asking' }).click();
  await tenantPage.getByLabel('Your reply').fill('A second synthetic reply.');
  await tenantPage.getByRole('button', { name: 'Send reply' }).click();
  await expect(tenantPage.getByText('A second synthetic reply.')).toBeVisible();
  await tenantPage
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Subscription' })
    .click();

  // Reporting the payment restores nothing; confirming it does.
  const reference = `E2E-OVERDUE-${Date.now()}`;
  const overdue = tenantPage.getByRole('form', { name: /^Payment for / });
  await overdue.getByLabel('Bank reference or receipt number').fill(reference);
  await overdue.getByRole('button', { name: 'Report this payment' }).click();
  await expect(reported).toContainText(reference);
  await tenantPage.reload();
  await expect(notice).toBeVisible();
  await page.reload();
  const overduePayment = page
    .getByRole('table', { name: 'Platform payments' })
    .getByRole('row')
    .filter({ hasText: reference });
  await overduePayment.getByRole('button', { name: 'Confirm' }).click();
  await expect(overduePayment).toContainText('Confirmed');
  await tenantPage.reload();
  await expect(summary).toContainText('Active');
  await expect(notice).toHaveCount(0);
  expect((await call(tenantPage, 'POST', '/v1/merchant/branches', { name: 'Second branch' })).status).toBe(
    201,
  );

  // Another business sees only its own, which is nothing.
  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  await signIn(otherPage, other, other.business);
  await otherPage.getByRole('link', { name: 'Subscription' }).click();
  await expect(otherPage.getByText('Your subscription has not been started yet.')).toBeVisible();
  await expect(otherPage.getByText('No invoices yet.')).toBeVisible();
  expect((await call(otherPage, 'GET', '/v1/merchant/subscription/invoices')).body.items).toEqual([]);
  expect((await call(otherPage, 'GET', `/v1/merchant/subscription/invoices/${printed}`)).status).toBe(404);

  // A platform member without the billing grant sees none of it.
  await clerkPage.goto('/platform');
  await expect(clerkPage.getByRole('link', { name: 'Billing' })).toHaveCount(0);
  await clerkPage.goto('/platform/billing');
  await expect(clerkPage.getByRole('main').getByRole('alert')).toContainText('cannot view billing');
  expect((await call(clerkPage, 'GET', '/v1/platform/billing/invoices')).status).toBe(403);
  expect(
    (
      await call(clerkPage, 'POST', '/v1/platform/billing/payment-account/proposals', {
        accountName: 'Someone else',
        bankName: 'Synthetic Bank',
        accountNumber: '1111111111',
        instructions: '',
      })
    ).status,
  ).toBe(403);
  expect((await call(clerkPage, 'GET', '/v1/platform/billing/subscriptions')).status).toBe(403);
  expect((await call(clerkPage, 'GET', '/v1/platform/billing/cancellations')).status).toBe(403);

  // Hiding the account is refused to them as well.
  expect((await call(clerkPage, 'POST', '/v1/platform/billing/payment-account/hide')).status).toBe(403);

  // An invoice issued by mistake is cancelled: one person asks, with a reason, and another confirms.
  billOverdue(tenant.email, 9);
  await tenantPage.reload();
  await expect(notice).toBeVisible();
  await page.reload();
  const ask = page.getByRole('form', { name: new RegExp(`^Cancel the invoice of ${tenant.business}`) });
  await ask.getByLabel('Why cancel').fill('Issued by mistake');
  await ask.getByRole('button', { name: 'Ask to cancel' }).click();
  const cancellation = (p: Page) =>
    p
      .getByRole('table', { name: 'Platform cancellations' })
      .getByRole('row')
      .filter({ hasText: tenant.business });
  await expect(cancellation(page)).toContainText('Somebody else must confirm');
  await expect(cancellation(page).getByRole('button', { name: 'Confirm the cancellation' })).toHaveCount(0);
  await expect(notice).toBeVisible();

  // The same person as before, now allowed to read billing and to verify, is the second one.
  const granted = await call(
    page,
    'PUT',
    `/v1/platform/staff/${(hired.body as { platformMembershipId: string }).platformMembershipId}/permissions`,
    { permissions: ['platform.billing.read', 'platform.billing.verify'] },
  );
  expect(granted.status).toBe(200);
  await clerkPage.goto('/platform/billing');
  await cancellation(clerkPage).getByRole('button', { name: 'Confirm the cancellation' }).click();
  await expect(cancellation(clerkPage)).toContainText('Cancelled');
  await tenantPage.reload();
  await expect(summary).toContainText('Active');
  await expect(notice).toHaveCount(0);
  await expect(mine).toContainText('Cancelled');
  await expect(summary).toContainText('NGN 0.00');

  // A request that a payment overtakes can only be declined.
  billOverdue(tenant.email, 10);
  await page.reload();
  await ask.getByLabel('Why cancel').fill('Asked before it was paid');
  await ask.getByRole('button', { name: 'Ask to cancel' }).click();
  await tenantPage.reload();
  const overtaking = `E2E-OVERTAKEN-${Date.now()}`;
  await overdue.getByLabel('Bank reference or receipt number').fill(overtaking);
  await overdue.getByRole('button', { name: 'Report this payment' }).click();
  await expect(reported).toContainText(overtaking);
  await page.reload();
  const third = page
    .getByRole('table', { name: 'Platform payments' })
    .getByRole('row')
    .filter({ hasText: overtaking });
  await third.getByRole('button', { name: 'Confirm' }).click();
  await expect(third).toContainText('Confirmed');
  await page.reload();
  const overtaken = page
    .getByRole('table', { name: 'Platform cancellations' })
    .getByRole('row')
    .filter({ hasText: 'Asked before it was paid' });
  await expect(overtaken).toContainText('Paid since it was asked for: it can only be declined.');
  await expect(overtaken.getByRole('button', { name: 'Confirm the cancellation' })).toHaveCount(0);
  await overtaken.getByRole('button', { name: 'Withdraw' }).click();
  await expect(overtaken).toContainText('Declined');

  // A notice that failed is listed for the team, sent again, and only then starts a last day to pay.
  billUnwarned(tenant.email, 20);
  await tenantPage.reload();
  await expect(mine).toContainText('Not set yet');
  await page.reload();
  const problem = page
    .getByRole('table', { name: 'Platform notice problems' })
    .getByRole('row')
    .filter({ hasText: tenant.business });
  await expect(problem).toContainText('The notice failed');
  await problem.getByRole('button', { name: 'Send again' }).click();
  await expect(problem).toHaveCount(0);
  releaseRelay();
  const relay = startRelay();
  try {
    await expect(async () => {
      await tenantPage.reload();
      await expect(mine).not.toContainText('Not set yet', { timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
  } finally {
    relay();
    sql(`SELECT jobs.relay_hold('browser journey finished');`);
  }

  // Background work: the administrator sees each scheduled task and what has died; the clerk is not offered it.
  await page.getByRole('link', { name: 'Background work' }).click();
  const tasks = page.getByRole('table', { name: 'Scheduled tasks' });
  await expect(tasks.getByRole('row').filter({ hasText: 'notifications.purge_old' })).toBeVisible();
  const dead = section(page, 'Dead events');
  await expect(dead.getByText('No dead events.').or(dead.getByRole('table'))).toBeVisible();
  await expect(clerkPage.getByRole('link', { name: 'Background work' })).toHaveCount(0);
  await clerkPage.goto('/platform/jobs');
  await expect(clerkPage.getByRole('main').getByRole('alert')).toContainText('cannot read background work');
  expect((await call(clerkPage, 'GET', '/v1/platform/jobs/scheduled-tasks')).status).toBe(403);
  expect((await call(clerkPage, 'GET', '/v1/platform/jobs/dead-events')).status).toBe(403);

  // One person is enough to hide the account, and the business is told why it is gone.
  await page.goto('/platform/billing');
  await section(page, 'Where businesses pay').getByRole('button', { name: 'Hide the account now' }).click();
  await tenantPage.goto('/subscription');
  await expect(whereToPay).toContainText('AlphaKolect is updating its payment details.');

  await clerkContext.close();
  await otherContext.close();
  await tenantContext.close();
});
