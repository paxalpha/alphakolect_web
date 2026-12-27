import { expect, type Locator, type Page } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { all } from './api';
import { check, step } from './capture';
import { naira, type Business, type Customer } from './release-setup';

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** Tab until the control has the focus, as a person with only a keyboard does. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 60; i += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${target}`);
}

type Hand = {
  press: (page: Page, target: Locator, key?: 'Enter' | 'Space') => Promise<void>;
  fill: (page: Page, target: Locator, value: string) => Promise<void>;
};
const keyboard: Hand = {
  async press(page, target, key = 'Enter') {
    if ((await target.getAttribute('type')) === 'radio') {
      // Tab enters a group of radios at its first; the arrows move within it.
      await tabTo(page, page.getByRole('radio').first());
      for (let i = 0; i < 100 && !(await target.evaluate((el) => el === document.activeElement)); i += 1)
        await page.keyboard.press('ArrowDown');
    } else await tabTo(page, target);
    await page.keyboard.press(key);
  },
  async fill(page, target, value) {
    await tabTo(page, target);
    await page.keyboard.type(value);
  },
};
const touch: Hand = {
  press: (_page, target) => target.tap(),
  async fill(page, target, value) {
    await target.tap();
    await page.keyboard.type(value);
  },
};

async function fits(page: Page, what: string) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  check(`${what} fits 390 wide`, width <= 390, `${width} px`);
}

async function collect(b: Business, c: Customer, hand: Hand, how: string) {
  const { context, page } = await b.open(`agent-${how}`, PHONE);
  await page.goto('/agent');
  await page.waitForLoadState('networkidle');
  await hand.fill(page, page.getByLabel('Email'), b.agentB.email);
  await hand.fill(page, page.getByLabel('Password'), b.agentB.password);
  await hand.press(page, page.getByRole('button', { name: 'Sign in' }));
  await hand.fill(page, page.getByLabel('Find a customer'), c.name);
  await hand.press(page, page.getByRole('button', { name: 'Find' }));
  await hand.press(page, page.getByRole('radio', { name: new RegExp(c.name) }), 'Space');
  await hand.fill(page, page.getByLabel('Cash collected (NGN)'), '800');
  await hand.press(page, page.getByRole('button', { name: 'Review' }));
  await fits(page, `the agent's confirmation (${how})`);
  await step(page, `r17-agent-${how}`, async () => {
    await hand.press(page, page.getByRole('button', { name: 'Confirm and record' }));
    await expect(page.getByRole('status').filter({ hasText: 'Recorded' })).toBeVisible();
  });
  await context.close();
}

/** The agent's collection and the cashier's hand-in on a phone, by keyboard alone and by touch alone. */
export async function keysAndTouch(b: Business) {
  const { context, page } = await b.open('cashier-phone', PHONE);
  await signIn(page, b.cashier, b.name);
  for (const [how, hand] of [
    ['keyboard', keyboard],
    ['touch', touch],
  ] as const) {
    const c = await b.customer(b.agentB);
    await collect(b, c, hand, how);
    const waiting = await all(
      b.o,
      `/v1/merchant/collections?status=recorded&agentMembershipId=${b.agentB.membershipId}`,
    );
    const cash = waiting.reduce((sum, w) => sum + BigInt(w.amount.amountMinor), 0n);
    // The pictures of the step before leave the window wide.
    await page.setViewportSize(PHONE.viewport);
    await page.goto('/remittances');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Agent').selectOption(b.agentB.membershipId);
    await expect(page.getByRole('checkbox').first()).toBeVisible();
    await hand.press(page, page.getByRole('button', { name: 'Select all' }));
    await hand.fill(page, page.getByLabel(/Cash counted/), naira(cash));
    await hand.press(page, page.getByRole('button', { name: 'Review approval' }));
    await fits(page, `the cashier's confirmation (${how})`);
    await step(page, `r18-cashier-${how}`, async () => {
      await hand.press(page, page.getByRole('button', { name: 'Confirm and approve' }));
      await expect(page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
    });
    const left = await all(
      b.o,
      `/v1/merchant/collections?status=recorded&agentMembershipId=${b.agentB.membershipId}`,
    );
    check(
      `the agent's collection and the cashier's hand-in work by ${how}`,
      left.length === 0,
      `${left.length} left waiting`,
    );
  }
  await context.close();
}
