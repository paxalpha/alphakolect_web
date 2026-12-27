import { expect, type Page } from '@playwright/test';
import { check, step } from './capture';

/** A customer added the way a person adds one, on the screen. */
export async function addCustomer(owner: Page) {
  await step(owner, 'e3-customer-filled-in', async () => {
    await owner.goto('/customers/new');
    await owner.getByLabel('Full name').fill('Added On The Screen Adébáyọ̀');
    await owner.getByLabel('Phone').fill('+2348039990001');
    // No agent, and each of the three.
    await expect(owner.getByLabel('Agent').locator('option')).toHaveCount(4);
  });
  await step(owner, 'e4-customer-added', async () => {
    await owner.getByRole('button', { name: 'Save customer' }).click();
    await expect(owner).toHaveURL(/\/customers\/[0-9a-f-]{36}$/);
  });
  check('a customer is added on the screen', /\/customers\/[0-9a-f-]{36}$/.test(owner.url()), owner.url());
}
