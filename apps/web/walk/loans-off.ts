import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { call, section } from '../e2e/support/browser';
import { check, step } from './capture';

/** The release has no loans or investments: every direct call is refused, and no screen offers them. */
export async function loansOff(owner: Page, others: { who: string; page: Page }[], customerId: string) {
  const product = {
    name: 'Market trader working capital (12 weeks)',
    interestRateBp: 1250,
    frequency: 'weekly',
    installments: 12,
    chargeMinor: '250000',
    minPrincipalMinor: '1000000',
    maxPrincipalMinor: '10000000000',
  };
  const plan = {
    name: 'Ninety-day fixed investment',
    rateBp: 900,
    termDays: 90,
    minPrincipalMinor: '1000000',
    maxPrincipalMinor: '10000000000',
  };
  // Shaped as the server's own ids are, so that the switch answers and not the body's validation.
  const noProduct = '01900000-0000-7000-8000-000000000000';
  const refused = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await call(owner, method, path, body, { idempotencyKey: randomUUID() });
    const off = res.status === 403 || res.status === 404 || res.status === 409;
    check(`refused by direct call: ${method} ${path}`, off, `${res.status} ${res.body?.error?.code ?? ''}`);
    return res.body as Record<string, any> | null;
  };
  const loan = await refused('POST', '/v1/merchant/loan-products', product);
  await refused('GET', '/v1/merchant/loan-products');
  await refused('GET', '/v1/merchant/loan-applications');
  await refused('POST', `/v1/merchant/customers/${customerId}/loan-applications`, {
    productId: loan?.productId ?? noProduct,
    principalMinor: '5000000',
  });
  const investment = await refused('POST', '/v1/merchant/investment-products', plan);
  await refused('GET', '/v1/merchant/investment-products');
  await refused('GET', '/v1/merchant/investment-applications');
  await refused('POST', `/v1/merchant/customers/${customerId}/investment-applications`, {
    productId: investment?.productId ?? noProduct,
    principalMinor: '10000000',
  });
  for (const { who, page } of [{ who: 'owner', page: owner }, ...others]) {
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle').catch(() => {});
    const links = await page.getByRole('link', { name: /^(Loans|Investments)$/ }).count();
    check(`no loan or investment link for the ${who}`, links === 0, `${links} links`);
    for (const [shot, product] of [
      ['e9b', 'loans'],
      ['e9c', 'investments'],
    ] as const) {
      let refusal = false;
      await step(page, `${shot}-${who}-${product}-by-address`, async () => {
        await page.goto(`/${product}`);
        await expect(
          page.getByRole('alert').filter({ hasText: `not allowed to view ${product}` }),
        ).toBeVisible();
        refusal = true;
      });
      check(`the ${product} address refuses the ${who}`, refusal, `/${product}`);
    }
    await step(page, `e9d-${who}-customer-without-them`, async () => {
      await page.goto(`/customers/${customerId}`);
      await expect(section(page, 'Savings')).toBeVisible();
    });
    const offered = await page.getByRole('region', { name: /^(Loans|Investments)$/ }).count();
    check(
      `no loan or investment part on the customer's page for the ${who}`,
      offered === 0,
      `${offered} parts`,
    );
  }
}
