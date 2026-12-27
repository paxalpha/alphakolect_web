import { randomUUID } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { call, signIn, type SignInAs } from '../e2e/support/browser';
import { check, step, watch } from './capture';

type Person = { who: SignInAs; membershipId: string };

/** The business changes hands: the platform transfers it, and each of the two signs in to what is now theirs. */
export async function ownershipTransfer(
  browser: Browser,
  platform: Page,
  merchantId: string,
  to: Person,
  from: { who: SignInAs; roleId: string },
  business: string,
) {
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
  check('ownership transfer succeeds', res.status < 300, `${res.status} ${res.body?.error?.code ?? ''}`);
  for (const [who, person, may] of [
    ['new-owner', to.who, true],
    ['former-owner', from.who, false],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    watch(page, who);
    await step(page, `g3-${who}-dashboard`, () => signIn(page, person, business));
    await step(page, `g4-${who}-staff`, () => page.goto('/staff'));
    const members = await call(page, 'GET', '/v1/merchant/members');
    check(
      may ? 'the new owner manages the people' : 'the former owner no longer manages the people',
      may ? members.status === 200 : members.status === 403,
      `${members.status}`,
    );
    await context.close();
  }
}
