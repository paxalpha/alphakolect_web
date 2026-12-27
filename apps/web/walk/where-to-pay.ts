import { expect, type Page } from '@playwright/test';
import { section } from '../e2e/support/browser';
import { check, step } from './capture';

/** The platform sets where businesses pay with two people; the business sees it; one person hides it. */
export async function whereToPay(owner: Page, admin: Page, second: Page) {
  const shown = section(owner, 'Where to pay');
  const settings = (page: Page) => section(page, 'Where businesses pay');
  const business = async () => {
    await owner.goto('/subscription');
    await expect(shown).toBeVisible();
  };
  let proposed = false;
  await step(admin, 'i1-platform-account-proposed', async () => {
    await admin.goto('/platform/billing');
    const form = admin.getByRole('form', { name: 'Payment account' });
    await form.getByLabel('Account name').fill('Synthetic AlphaKolect');
    await form.getByLabel('Bank').fill('Synthetic Bank');
    await form.getByLabel('Account number').fill('0123456789');
    await form.getByLabel('Instructions (optional)').fill('Quote your business name.');
    await form.getByRole('button', { name: 'Propose this account' }).click();
    await expect(settings(admin)).toContainText('You proposed it: somebody else must confirm it.');
    proposed = true;
  });
  let unseen = false;
  await step(owner, 'i2-owner-before-confirmation', async () => {
    await business();
    await expect(shown).toContainText('AlphaKolect has not set a payment account yet.');
    unseen = true;
  });
  check(
    'one person alone sets no payment account',
    proposed && unseen,
    'proposed, not shown to the business',
  );
  let confirmed = false;
  await step(second, 'i3-platform-account-confirmed', async () => {
    await second.goto('/platform/billing');
    await settings(second).getByRole('button', { name: 'Confirm this account' }).click();
    await expect(settings(second).getByRole('status')).toContainText('Confirmed.');
  });
  await step(owner, 'i4-owner-sees-account', async () => {
    await business();
    await expect(shown).toContainText('0123456789');
    await expect(shown).toContainText('Quote your business name.');
    confirmed = true;
  });
  check('the business sees the account two people set', confirmed, '/subscription');
  let hidden = false;
  await step(admin, 'i5-platform-account-hidden', async () => {
    await admin.goto('/platform/billing');
    await settings(admin).getByRole('button', { name: 'Hide the account now' }).click();
    await expect(settings(admin)).toContainText('The account is hidden');
  });
  await step(owner, 'i6-owner-account-hidden', async () => {
    await business();
    await expect(shown).toContainText('AlphaKolect is updating its payment details.');
    await expect(shown).not.toContainText('0123456789');
    hidden = true;
  });
  check('one person hides the account and the business is told', hidden, '/subscription');
}
