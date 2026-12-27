import { randomBytes, randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { call, section, setUpFactor } from '../e2e/support/browser';
import { billOverdue, billUnwarned } from '../e2e/support/clock';
import { lagosDay } from '../e2e/support/date';
import { API, mailedToken } from '../e2e/support/synthetic';
import { note, step, watch } from './capture';
import { whereToPay } from './where-to-pay';

// What happens to a business's subscription when things go wrong: an invoice left unpaid, a notice that did not
// arrive, and an invoice issued by mistake. The invoices are staged as the browser tests stage them.

type World = {
  owner: Page;
  agent: Page;
  admin: Page;
  browser: Browser;
  request: APIRequestContext;
  ownerEmail: string;
  business: string;
};

export async function invoices({ owner, agent, admin, browser, request, ownerEmail, business }: World) {
  const overdueDay = lagosDay(-8);
  const unwarnedDay = lagosDay(-12);
  const row = (page: Page, table: string, has: string) =>
    page.getByRole('table', { name: table }).getByRole('row').filter({ hasText: has });

  // Overdue: what the owner, their records and the field agent then meet.
  await step(owner, 'd0-owner-overdue', async () => {
    billOverdue(ownerEmail, 8);
    await owner.goto('/dashboard');
    await expect(owner.getByRole('region', { name: 'Payment overdue' })).toBeVisible();
  });
  await step(owner, 'd1-owner-overdue-records', () => owner.goto('/customers'));
  await step(owner, 'd2-owner-overdue-change', async () => {
    await owner.goto('/customers/new');
    await owner.getByLabel('Full name').fill('Added While Restricted');
    await owner.getByLabel('Phone').fill('+2348039999999');
    await owner.getByRole('button', { name: 'Save customer' }).click();
    await owner.waitForTimeout(1500);
  });
  await step(agent, 'd3-agent-overdue', async () => {
    await agent.getByLabel('Find a customer').fill('');
    await agent.getByRole('button', { name: 'Find' }).click();
    await agent.getByRole('radio').first().check();
    await agent.getByLabel('Cash collected (NGN)').fill('1,000');
    await agent.getByRole('button', { name: 'Review' }).click();
    await agent.getByRole('button', { name: 'Confirm and record' }).click();
    await agent.waitForTimeout(1500);
  });

  // A notice that did not arrive, sent again.
  await step(admin, 'd4-platform-notice-problem', async () => {
    billUnwarned(ownerEmail, 12);
    await admin.goto('/platform/billing');
    await expect(row(admin, 'Platform notice problems', unwarnedDay)).toBeVisible();
  });
  await step(admin, 'd5-platform-notice-sent-again', async () => {
    await row(admin, 'Platform notice problems', unwarnedDay)
      .getByRole('button', { name: 'Send again' })
      .click();
    await expect(section(admin, 'Notices needing attention')).toContainText('on its way again');
  });

  // Cancelling takes two people: the administrator asks, a second platform member confirms.
  await step(admin, 'd6-platform-cancel-asked', async () => {
    await admin.goto('/platform/billing');
    const ask = admin.getByRole('form', { name: `Cancel the invoice of ${business} for ${overdueDay}` });
    await ask.getByLabel('Why cancel').fill('Issued by mistake: the business was still in its free trial');
    await ask.getByRole('button', { name: 'Ask to cancel' }).click();
    await expect(row(admin, 'Platform cancellations', overdueDay)).toContainText(
      'Somebody else must confirm',
    );
  });
  const context = await browser.newContext();
  const second = await context.newPage();
  watch(second, 'second-admin');
  await step(second, 'd7-platform-cancel-confirmed', async () => {
    const who = {
      email: `verifier-${randomBytes(4).toString('hex')}@example.test`,
      password: `synthetic ${randomBytes(12).toString('hex')}`,
    };
    const hired = await call(
      admin,
      'POST',
      '/v1/platform/staff',
      { email: who.email, role: 'support' },
      { idempotencyKey: randomUUID() },
    );
    expect(hired.status).toBe(201);
    const token = await mailedToken(request, who.email, 'set-password');
    const set = await request.post(`${API}/v1/auth/password/setup`, {
      data: { token, password: who.password },
    });
    expect(set.status()).toBe(204);
    const id = (hired.body as { platformMembershipId: string }).platformMembershipId;
    const granted = await call(
      admin,
      'PUT',
      `/v1/platform/staff/${id}/permissions`,
      { permissions: ['platform.billing.read', 'platform.billing.verify', 'platform.billing.account'] },
      { idempotencyKey: randomUUID() },
    );
    expect(granted.status).toBe(200);
    await second.goto('/platform/login');
    await second.getByLabel('Email').fill(who.email);
    await second.getByLabel('Password').fill(who.password);
    await second.getByRole('button', { name: 'Sign in', exact: true }).click();
    await setUpFactor(second);
    await expect(second).toHaveURL(/\/platform$/);
    await second.goto('/platform/billing');
    await row(second, 'Platform cancellations', overdueDay)
      .getByRole('button', { name: 'Confirm the cancellation' })
      .click();
    await expect(row(second, 'Platform cancellations', overdueDay)).toContainText('Cancelled');
  });
  await step(owner, 'd8-owner-invoice-cancelled', async () => {
    await owner.goto('/subscription');
    await expect(owner.getByRole('table', { name: 'Your invoices' })).toContainText('Cancelled');
    note(
      'day.txt',
      `overdue notices left after cancelling: ${await owner.getByRole('region', { name: 'Payment overdue' }).count()}`,
    );
  });
  await step(owner, 'd9-owner-after-cancel-notifications', () => owner.goto('/notifications'));
  await whereToPay(owner, admin, second);
  await context.close();
}
