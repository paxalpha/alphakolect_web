import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { call, enterRecoveryCode, enterSignIn, type SignInAs } from '../e2e/support/browser';
import { capture, check, step, watch } from './capture';

type Person = { who: SignInAs; membershipId: string };

/** The business changes hands: the platform transfers it, and each of the two signs in to what is now theirs. */
export async function ownershipTransfer(
  browser: Browser,
  platform: Page,
  merchantId: string,
  to: Person,
  from: { who: SignInAs; roleId: string },
) {
  let onScreen = false;
  await step(platform, 'g2a-platform-transfer-screen', async () => {
    await platform.goto('/platform/merchants');
    await platform.getByRole('row').filter({ hasText: 'Synthetic' }).getByRole('button').first().click();
    const form = platform.getByRole('region', { name: 'Ownership' });
    const choice = form.getByRole('option', { name: new RegExp(to.who.email) });
    await form.getByLabel('New owner').selectOption((await choice.getAttribute('value'))!);
    await form.getByRole('button', { name: 'Transfer ownership' }).click();
    await capture(platform, 'g2b-platform-transfer-review');
    await form.getByRole('button', { name: 'Confirm transfer of ownership' }).click();
    await expect(form.getByRole('status')).toContainText('is now the owner');
    onScreen = true;
  });
  check('a platform screen transfers ownership', onScreen, '/platform/merchants');
  // Without the screen the transfer still goes through the API, so that what follows is walked either way.
  if (!onScreen) {
    const res = await call(
      platform,
      'POST',
      `/v1/platform/merchants/${merchantId}/transfer-ownership`,
      {
        newOwnerMembershipId: to.membershipId,
        formerOwnerRoleId: from.roleId,
        deactivateFormerOwner: false,
      },
      { idempotencyKey: randomUUID() },
    );
    check(
      'ownership transfer succeeds through the API',
      res.status < 300,
      `${res.status} ${res.body?.error?.code ?? ''}`,
    );
  }
  for (const [who, person, may] of [
    ['new-owner', to.who, true],
    ['former-owner', from.who, false],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    watch(page, who);
    // A restricted business's owner lands on the subscription page, so no particular heading is waited for.
    await step(page, `g3-${who}-first-page`, async () => {
      await enterSignIn(page, person);
      await enterRecoveryCode(page, person.factor!);
      await expect(page).not.toHaveURL(/\/login/);
    });
    await step(page, `g4-${who}-staff`, () => page.goto('/staff'));
    // The former owner stays as staff, with whatever role the transfer gave them: what that role reads is theirs.
    const mine = await call(page, 'GET', '/v1/merchant/membership');
    const kind = (mine.body as unknown as { kind?: string }).kind;
    check(
      may ? 'the new owner is the owner' : 'the former owner is now staff',
      mine.status === 200 && kind === (may ? 'owner' : 'staff'),
      `${mine.status} ${kind ?? ''}`,
    );
    await context.close();
  }
}
