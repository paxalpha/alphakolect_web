import { expect, type Browser } from '@playwright/test';
import { enterSignIn, heading, offerRecoveryCode, type SignInAs } from '../e2e/support/browser';
import { check, step, watch } from './capture';

/** Signing in again, by someone who has a second factor: the code asked for, a wrong one, then the way in. */
export async function secondFactor(browser: Browser, who: SignInAs, business: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  watch(page, 'owner-again');
  await step(page, 'e0-second-factor-asked', async () => {
    await enterSignIn(page, who);
    await expect(page).toHaveURL(/\/login\/code$/);
  });
  await step(page, 'e1-second-factor-wrong-code', async () => {
    await page.getByLabel('Code from your authenticator app').fill('000000');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
  });
  await step(page, 'e2-second-factor-recovery-code', async () => {
    await offerRecoveryCode(page, who.factor!.recoveryCodes.shift()!);
    await expect(heading(page, business)).toBeVisible();
  });
  check(
    'sign-in asks an owner for the second factor, and lets them in with it',
    await heading(page, business).isVisible(),
    page.url(),
  );
  await context.close();
}
