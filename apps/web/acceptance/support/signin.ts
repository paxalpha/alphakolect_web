import { expect, type Page } from '@playwright/test';
import { totpCode } from '../../demo/totp.mjs';
import { enterSignIn, heading, type SignInAs } from '../../e2e/support/browser';
import { secret } from './record';

export const alert = (page: Page) => page.getByRole('main').getByRole('alert');
export const said = async (page: Page) =>
  (await alert(page).allInnerTexts()).join(' / ').replace(/\s+/g, ' ');

export async function submitCode(page: Page, code: string) {
  await page.getByRole('button', { name: 'Continue', exact: true }).waitFor();
  await page.getByLabel('Code from your authenticator app').fill(code);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

export async function submitRecovery(page: Page, code: string) {
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await page.getByLabel('Recovery code', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

/** The password, then the second-factor set-up screen. Returns the key, which is kept out of everything written. */
export async function startEnrolment(page: Page, who: SignInAs) {
  secret(who.password);
  await enterSignIn(page, who);
  await expect(page).toHaveURL(/\/login\/enrol$/);
  await page.getByRole('button', { name: 'Set up the second factor' }).click();
  const key = await page.getByText('Key:').locator('code').innerText();
  secret(key);
  return key;
}

/** A right code on the set-up screen, the recovery codes kept, and in. */
export async function finishEnrolment(page: Page, who: SignInAs, key: string, business: string) {
  await page.getByLabel('Code the app shows').fill(totpCode(key));
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const list = page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
  await expect(list).toHaveCount(10);
  const recoveryCodes = await list.allInnerTexts();
  secret(...recoveryCodes);
  who.factor = { secret: key, recoveryCodes };
  await page.getByLabel('I have saved these codes').check();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(heading(page, business)).toBeVisible();
}

export async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
}

/** Back, and by address: nothing of the business may show to a person who has left. */
export async function nothingAfterLeaving(page: Page, words: string[]) {
  await page.goBack();
  await page.waitForTimeout(1500);
  const seen = [await page.locator('body').innerText()];
  await page.goto('/customers');
  await expect(page).toHaveURL(/\/login/);
  seen.push(await page.locator('body').innerText());
  return words.filter((word) => seen.some((text) => text.includes(word)));
}
