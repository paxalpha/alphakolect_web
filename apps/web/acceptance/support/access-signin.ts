import { expect } from '@playwright/test';
import { totpCode } from '../../demo/totp.mjs';
import { enterSignIn, heading, section } from '../../e2e/support/browser';
import { all, api, enter, mailed, type Business, type Customer, type Member } from './business';
import { secret, type Area } from './record';
import {
  alert,
  finishEnrolment,
  nothingAfterLeaving,
  said,
  signOut,
  startEnrolment,
  submitCode,
  submitRecovery,
} from './signin';

export type Cast = {
  b: Business;
  admin: Member;
  cashier: Member;
  agent: Member;
  customer: Customer;
};

/** The second factor, password reset, links used twice, and access ending while a page is open. */
export async function signInScenarios(run: Area, cast: Cast, request: Parameters<typeof mailed>[0]) {
  const { b, admin, cashier, agent, customer } = cast;
  const words = [customer.name, customer.phone];
  const adminPage = await b.open();

  await run.scenario(
    {
      id: 'A-01',
      title: 'Second factor set-up refuses a wrong code',
      start: 'an administrator (every grantable permission) signing in for the first time',
      expected: 'sent to set up the second factor; a wrong code is refused; a right one lets them in',
    },
    async (s) => {
      s.watch(adminPage);
      const key = await startEnrolment(adminPage, admin);
      await adminPage.goto('/customers');
      await adminPage.waitForTimeout(1500);
      const early = await adminPage.locator('body').innerText();
      s.check(
        !early.includes(customer.name),
        `before the factor is set up no customer is shown (${adminPage.url()})`,
      );
      await adminPage.goto('/login/enrol');
      // Coming back starts again, with a new key.
      await adminPage.getByRole('button', { name: 'Set up the second factor' }).click();
      const again = await adminPage.getByText('Key:').locator('code').innerText();
      secret(again, key);
      await adminPage.getByLabel('Code the app shows').fill('000000');
      await adminPage.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(alert(adminPage)).toBeVisible();
      s.check(
        (await said(adminPage)).includes('That code is not right'),
        `wrong code: ${await said(adminPage)}`,
      );
      await s.shot(adminPage, 'wrong-code');
      await finishEnrolment(adminPage, admin, again, b.name);
      s.check(true, 'a right code is accepted and the business opens');
    },
  );

  await run.scenario(
    {
      id: 'A-02',
      title: 'Second step refuses a wrong code and a code used before',
      start: 'the administrator, factor set up, signed out',
      expected: 'wrong code refused; right code accepted once; the same code again refused',
    },
    async (s) => {
      s.watch(adminPage);
      await signOut(adminPage);
      const left = await nothingAfterLeaving(adminPage, words);
      s.check(left.length === 0, `after sign-out, back and by address nothing is shown ${left.join()}`);
      await enterSignIn(adminPage, admin);
      await expect(adminPage).toHaveURL(/\/login\/code$/);
      await submitCode(adminPage, '000000');
      await expect(alert(adminPage)).toBeVisible();
      s.check(adminPage.url().endsWith('/login/code'), `wrong code: ${await said(adminPage)}`);
      const code = totpCode(admin.factor!.secret, 1);
      secret(code);
      await submitCode(adminPage, code);
      await expect(heading(adminPage, b.name)).toBeVisible();
      await signOut(adminPage);
      await enterSignIn(adminPage, admin);
      await submitCode(adminPage, code);
      await adminPage.waitForTimeout(2000);
      s.check(
        adminPage.url().endsWith('/login/code'),
        `the used code again: ${(await said(adminPage)) || adminPage.url()}`,
      );
      await s.shot(adminPage, 'reused-code');
    },
  );

  await run.scenario(
    {
      id: 'A-03',
      title: 'A recovery code works once',
      start: 'the administrator at the second step',
      expected: 'accepted the first time, refused the second',
    },
    async (s) => {
      s.watch(adminPage);
      const code = admin.factor!.recoveryCodes.shift()!;
      await adminPage.goto('/login');
      await enterSignIn(adminPage, admin);
      await submitRecovery(adminPage, code);
      await expect(heading(adminPage, b.name)).toBeVisible();
      await signOut(adminPage);
      await enterSignIn(adminPage, admin);
      await submitRecovery(adminPage, code);
      await adminPage.waitForTimeout(2000);
      s.check(
        adminPage.url().endsWith('/login/code'),
        `the used recovery code again: ${await said(adminPage)}`,
      );
      await adminPage.goto('/login');
      await enter(adminPage, admin, b.name);
      s.check(true, 'another recovery code lets them in');
    },
  );

  const cashierPage = await b.open();
  await run.scenario(
    {
      id: 'A-04',
      title: 'Sign-in and sign-out of owner, cashier and agent',
      start: 'each signed in on their own page',
      expected: 'each gets their own page; after sign-out nothing comes back',
    },
    async (s) => {
      s.watch(cashierPage);
      await enter(cashierPage, cashier, b.name);
      await cashierPage.goto('/customers');
      await expect(cashierPage.getByRole('link', { name: customer.name })).toBeVisible();
      await signOut(cashierPage);
      let left = await nothingAfterLeaving(cashierPage, words);
      s.check(left.length === 0, `cashier signed out: nothing shown ${left.join()}`);

      const ownerPage = await b.open();
      await enter(ownerPage, b.owner, b.name);
      await ownerPage.goto('/customers');
      await signOut(ownerPage);
      left = await nothingAfterLeaving(ownerPage, words);
      s.check(left.length === 0, `owner signed out: nothing shown ${left.join()}`);

      const agentPage = await b.open({ viewport: { width: 390, height: 844 } });
      s.watch(agentPage);
      await signInAgent(agentPage, agent);
      await expect(agentPage.getByRole('heading', { name: 'Record a collection' })).toBeVisible();
      await agentPage.getByRole('button', { name: 'Sign out' }).click();
      await expect(agentPage.getByRole('button', { name: 'Sign in' })).toBeVisible();
      await agentPage.reload();
      await expect(agentPage.getByRole('button', { name: 'Sign in' })).toBeVisible();
      const text = await agentPage.locator('body').innerText();
      s.check(!words.some((w) => text.includes(w)), 'agent signed out: nothing shown after a reload');
    },
  );

  await run.scenario(
    {
      id: 'A-05',
      title: 'Session gone in the middle of a task',
      start: 'the owner confirming a customer deactivation, cookies then removed as at expiry',
      expected: 'told the session ended or sent to sign in; then nothing is shown; the customer is unchanged',
    },
    async (s) => {
      const page = await b.open();
      s.watch(page);
      await enter(page, b.owner, b.name);
      await page.goto(`/customers/${customer.id}`);
      await page.getByRole('button', { name: 'Deactivate customer' }).click();
      await page.context().clearCookies();
      await page.getByRole('button', { name: 'Confirm deactivation' }).click();
      await page.waitForTimeout(5000);
      await s.shot(page, 'ended');
      // Sent to sign in, or told on the spot that the session has ended, with the customer no longer shown.
      const reads = (await page.getByRole('main').innerText()).replace(/\s+/g, ' ').slice(0, 600);
      const told = reads.includes('Your session has ended. Sign in again.') && !reads.includes(customer.name);
      s.check(/\/login\?ended$/.test(page.url()) || told, `on confirming: ${reads}`);
      if (told) {
        await page.getByRole('link', { name: 'Sign in' }).click();
        await expect(page).toHaveURL(/\/login/);
        s.check(true, 'its Sign in link opens the sign-in page');
      }
      await page.goto(`/customers/${customer.id}`);
      await expect(page).toHaveURL(/\/login/);
      s.check(
        !(await page.locator('body').innerText()).includes(customer.name),
        'asked again, nothing is shown',
      );
      const listed = await all(b.page, '/v1/merchant/customers');
      s.check(
        listed.find((c) => c.customerId === customer.id)?.status === 'active',
        'the customer is still active',
      );
    },
  );

  await run.scenario(
    {
      id: 'A-06',
      title: 'A staff member deactivated while signed in',
      start:
        'the cashier on the hand-in screen, ready to confirm; the owner deactivates them on the Staff page',
      expected: 'the confirmation records nothing and the cashier is no longer in',
    },
    async (s) => {
      s.watch(cashierPage);
      s.watch(b.page);
      await b.collect(agent, customer.id, '100000');
      await cashierPage.goto('/login');
      await enter(cashierPage, cashier, b.name);
      await cashierPage.goto('/remittances');
      await cashierPage.getByLabel('Agent').selectOption(agent.membershipId);
      await cashierPage.getByRole('button', { name: /^Select (all|first)/ }).click();
      await cashierPage.getByLabel(/Cash counted/).fill('1000');
      await cashierPage.getByRole('button', { name: 'Review approval' }).click();
      const before = (await all(b.page, '/v1/merchant/remittances')).length;

      await b.page.goto('/staff');
      const row = section(b.page, 'Memberships').getByRole('row').filter({ hasText: cashier.email });
      await row.getByRole('button', { name: 'Deactivate' }).click();
      await b.page.getByRole('button', { name: 'Confirm deactivation' }).click();
      await expect(row).toContainText('Deactivated');

      await cashierPage.getByRole('button', { name: 'Confirm and approve' }).click();
      await cashierPage.waitForTimeout(3000);
      await s.shot(cashierPage, 'after-confirm');
      s.check((await all(b.page, '/v1/merchant/remittances')).length === before, 'no hand-in was recorded');
      const text = await cashierPage.locator('body').innerText();
      s.check(!text.includes(customer.name), `no customer is on their page (${cashierPage.url()})`);
      await enterSignIn(cashierPage, cashier);
      await cashierPage.waitForTimeout(2000);
      s.check(
        !(await heading(cashierPage, b.name).isVisible()),
        `they cannot sign in again: ${await said(cashierPage)}`,
      );

      await row.getByRole('button', { name: 'Reactivate' }).click();
      await b.page.getByRole('button', { name: 'Confirm reactivation' }).click();
      await expect(row).toContainText('Active');
      s.check(true, 'reactivated by the owner for the later scenarios');
    },
  );

  await run.scenario(
    {
      id: 'A-07',
      title: 'An agent deactivated while about to record cash',
      start: 'the agent at "Confirm and record"; the owner deactivates them',
      expected: 'nothing is recorded and the agent is told',
    },
    async (s) => {
      const page = await b.open({ viewport: { width: 390, height: 844 } });
      s.watch(page);
      await signInAgent(page, agent);
      await page.getByLabel('Find a customer').fill(customer.name);
      await page.getByRole('button', { name: 'Find' }).click();
      await page.getByRole('radio', { name: new RegExp(customer.name) }).check();
      await page.getByLabel('Cash collected (NGN)').fill('500');
      await page.getByRole('button', { name: 'Review' }).click();
      const count = async () => (await all(b.page, '/v1/merchant/collections')).length;
      const before = await count();
      const state = (action: 'deactivate' | 'reactivate') =>
        api(b.page, 'POST', `/v1/merchant/members/${agent.membershipId}/${action}`);
      await state('deactivate');
      await page.getByRole('button', { name: 'Confirm and record' }).click();
      await page.waitForTimeout(3000);
      await s.shot(page, 'after-confirm');
      s.check((await count()) === before, 'nothing was recorded');
      const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
      s.check(!/Recorded NGN/.test(text), `the agent reads: ${text.slice(0, 200)}`);
      await state('reactivate');
    },
  );

  await run.scenario(
    {
      id: 'A-08',
      title: 'Password reset through the pages',
      start: 'the cashier signed in; they ask for a reset link',
      expected:
        'same words for a known and an unknown address; new password works; old does not; other sessions end; link works once',
    },
    async (s) => {
      const page = await b.open();
      s.watch(page);
      const words_ = async (email: string) => {
        await page.goto('/forgot-password');
        await page.getByLabel('Your email address').fill(email);
        await page.getByRole('button', { name: 'Send me a link' }).click();
        await expect(page.getByRole('status')).toBeVisible();
        return (await page.getByRole('status').innerText()).replace(email, 'ADDRESS');
      };
      const unknown = await words_(`nobody-${b.id}@example.test`);
      const known = await words_(cashier.email);
      s.check(known === unknown, `known and unknown addresses read alike: ${known}`);

      await cashierPage.goto('/login');
      await enter(cashierPage, cashier, b.name);
      const token = await mailed(request, cashier.email, 'reset-password');
      const old = { ...cashier };
      const next = `synthetic reset ${b.id} ${Date.now()}`;
      secret(next);
      const choose = async () => {
        await page.goto('about:blank');
        await page.goto(`/reset-password#token=${token}`);
        await page.getByLabel('New password').fill(next);
        await page.getByLabel('Repeat the password').fill(next);
        await page.getByRole('button', { name: 'Save the password' }).click();
      };
      await choose();
      await expect(page.getByRole('status')).toContainText('Your password is changed');
      s.check(!page.url().includes('token'), 'the token is gone from the address');
      cashier.password = next;
      await cashierPage.goto('/customers');
      await cashierPage.waitForTimeout(2000);
      s.check(
        /\/login/.test(cashierPage.url()),
        `the session open before the reset has ended (${cashierPage.url()})`,
      );
      await enterSignIn(cashierPage, old);
      await expect(alert(cashierPage)).toBeVisible();
      s.check((await said(cashierPage)).includes('not right'), `old password: ${await said(cashierPage)}`);
      await cashierPage.goto('/login');
      await enter(cashierPage, cashier, b.name);
      s.check(true, 'new password signs in');
      await choose();
      await expect(alert(page)).toBeVisible();
      s.check((await said(page)).includes('expired or was already used'), `link again: ${await said(page)}`);
      await s.shot(page, 'link-again');
    },
  );

  await run.scenario(
    {
      id: 'A-09',
      title: 'An invitation link used twice',
      start: 'a new person invited as an agent',
      expected: 'the first use sets the password; the second is refused and changes nothing',
    },
    async (s) => {
      const page = await b.open();
      s.watch(page);
      const email = `twice-${b.id}@example.test`;
      await api(b.page, 'POST', '/v1/merchant/invitations', {
        email,
        displayName: 'Invited Twice',
        kind: 'agent',
      });
      const token = await mailed(request, email, 'set-password');
      const use = async (password: string) => {
        secret(password);
        await page.goto('about:blank');
        await page.goto(`/set-password#token=${token}`);
        await page.getByLabel('New password').fill(password);
        await page.getByLabel('Repeat the password').fill(password);
        await page.getByRole('button', { name: 'Save the password' }).click();
      };
      const first = `synthetic first ${b.id}`;
      await use(first);
      await expect(page.getByRole('status')).toContainText('Your password is saved');
      await use(`synthetic second ${b.id}`);
      await expect(alert(page)).toBeVisible();
      s.check((await said(page)).includes('expired or was already used'), `second use: ${await said(page)}`);
      const agentPage = await b.open();
      await signInAgent(agentPage, { email, password: first });
      await expect(agentPage.getByRole('heading', { name: 'Record a collection' })).toBeVisible();
      s.check(true, 'the first password still signs in');
    },
  );
}

export async function signInAgent(
  page: import('@playwright/test').Page,
  who: { email: string; password: string },
) {
  await page.goto('/agent');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
