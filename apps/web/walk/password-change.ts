import { randomBytes } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { call, enterSignIn, signIn, type SignInAs } from '../e2e/support/browser';
import { check, step, watch } from './capture';

/** A password changed: the wrong current one refused, every session ended, the old password no longer a way in. */
export async function passwordChange(browser: Browser, page: Page, who: SignInAs, business: string) {
  const next = `synthetic ${randomBytes(12).toString('hex')}`;
  const change = (currentPassword: string) =>
    call(page, 'POST', '/v1/auth/password/change', { currentPassword, newPassword: next });
  await page.goto('/dashboard');
  const wrong = await change('not the current password');
  check('password change refuses a wrong current password', wrong.status === 401, `${wrong.status}`);
  let onScreen = false;
  await step(page, 'g0a-password-screen', async () => {
    await page.goto('/password');
    await expect(page.getByRole('heading', { name: 'Change password' })).toBeVisible();
    await page.getByLabel('Current password').fill(who.password);
    await page.getByLabel('New password').fill(next);
    await page.getByLabel('Repeat the password').fill(next);
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByRole('status')).toContainText('Your password is changed');
    onScreen = true;
  });
  check('a screen changes the password', onScreen, '/password');
  // Without the screen the change still goes through the API, so that what follows is walked either way.
  if (!onScreen) {
    const done = await change(who.password);
    check('password change succeeds through the API', done.status === 204, `${done.status}`);
  }
  await step(page, 'g0-password-changed-old-session', async () => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });
  const context = await browser.newContext();
  const again = await context.newPage();
  watch(again, 'password-changed');
  await step(again, 'g1-old-password-refused', async () => {
    await enterSignIn(again, who);
    await expect(again.getByRole('alert').first()).toBeVisible();
  });
  who.password = next;
  await step(again, 'g2-new-password-signs-in', () => signIn(again, who, business));
  check('the new password signs in', !/\/login/.test(again.url()), again.url());
  await context.close();
}
