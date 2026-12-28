import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { formatMoney } from '../src/money';
import { section } from '../e2e/support/browser';
import { agentSession } from '../e2e/support/demo';
import { lagosDay } from '../e2e/support/date';
import { api, newBusiness, type Business, type Member } from './support/business';
import { reconcile } from './support/reconcile';
import { area, type Scenario } from './support/record';

// Money acceptance of candidate 3 on the real pages: collections, hand-ins, withdrawals and target savings, the ledger
// entries behind them, and the reports. A business of this file's own, everything invented. What apps/web/e2e already
// proves on the same page is cited in where-proven.md, not repeated.

const WHERE = `# Proven elsewhere, not repeated here

| Item | Proven in |
|---|---|
| Counted cash wrong once, then approved; target transfer with a lost answer; more than target holds; books after | apps/web/e2e/journey.spec.ts |
| Several batches of one hand-in, each collection once, over two pages | apps/web/e2e/remittance-hand-in.spec.ts |
| The same hand-in pressed twice, from two tabs or sent twice; a collection recorded twice; a withdrawal permission withdrawn (without the permission); opening balance recorded, a second refused, reversed, replaced | apps/web/e2e/refusals.spec.ts |
| Manual journal entry and its reversal with a lost answer; a month closed, a date in it refused, reopened | apps/web/e2e/ledger-writes.spec.ts |
| Cancel with a reason, a lost answer while recording, filters by status, agent, customer and hand-in | apps/web/e2e/collections-management.spec.ts |

Not testable in a browser without writing to the database: a second savings cycle (31 days later) and the entry dated in
the hour after 23:00 UTC (packages/db/test/savings.test.ts, wat-calendar.test.ts). Export or print: the app offers none.
`;

test.use({ actionTimeout: 15_000 });

let b: Business;
let owner: Page;
let worker: Member;
let phone: Awaited<ReturnType<typeof agentSession>>;

const naira = (kobo: string | bigint) => formatMoney({ amountMinor: String(kobo), currency: 'NGN' });
const typed = (kobo: string) => naira(kobo).slice(4);
const held = (customerId: string) =>
  api(owner, 'GET', `/v1/merchant/customers/${customerId}/savings`) as unknown as Promise<
    Schemas['CustomerSavings']
  >;
const listedOf = async <T>(path: string) => (await api(owner, 'GET', path)).items as T[];
const trialBalance = () =>
  api(owner, 'GET', `/v1/merchant/reports/trial-balance?asOf=${lagosDay()}`) as unknown as Promise<
    Schemas['TrialBalance']
  >;
const account = async (code: string) =>
  (await listedOf<Schemas['LedgerAccount']>('/v1/merchant/ledger/accounts')).find(
    (a) => a.code === code && a.subject === null,
  )!;
const statement = async (code: string) =>
  api(
    owner,
    'GET',
    `/v1/merchant/ledger/accounts/${(await account(code)).accountId}/statement?from=${lagosDay(-90)}&to=${lagosDay(1)}&limit=100`,
  ) as unknown as Promise<Schemas['AccountStatement']>;
const closing = async (code: string) => (await statement(code)).closingBalance.amountMinor;

/** What the server holds: one customer's wallets and the control accounts. */
async function books(customerId: string) {
  const wallets = await held(customerId);
  const trial = await trialBalance();
  return {
    savings: wallets.savings.amountMinor,
    target: wallets.targetSavings.amountMinor,
    awaiting: wallets.awaitingConfirmation.amountMinor,
    cash: await closing('1200'),
    customerSavings: await closing('2100'),
    customerTarget: await closing('2110'),
    firstContributionFees: await closing('4100'),
    commission: await closing('4110'),
    trialDebit: trial.totalDebit.amountMinor,
    trialCredit: trial.totalCredit.amountMinor,
  };
}
type Books = Awaited<ReturnType<typeof books>>;
/** The balances before and after, written into the scenario's row. */
function moved(s: Scenario, before: Books, after: Books) {
  for (const key of Object.keys(before) as (keyof Books)[])
    if (before[key] !== after[key]) s.money(key, before[key], after[key]);
  s.check(
    after.trialDebit === after.trialCredit,
    `trial balance ${after.trialDebit} / ${after.trialCredit} kobo`,
  );
}
const same = (s: Scenario, before: Books, after: Books) =>
  s.check(JSON.stringify(before) === JSON.stringify(after), `nothing moved: ${JSON.stringify(after)}`);

async function packageNamed(
  kind: 'fixed' | 'flexible',
  amountMinor: string,
  fee: { feeRule: 'first_contribution' } | { feeRule: 'percentage'; feeRateBp: number },
) {
  const name = `Money ${kind} ${randomUUID().slice(0, 8)}`;
  const made = await api(owner, 'POST', '/v1/merchant/packages', { name, kind, amountMinor, ...fee });
  return { name, packageId: made.packageId as string };
}
async function customer(packageId?: string) {
  const c = await b.customer(worker);
  if (packageId) await api(owner, 'PUT', `/v1/merchant/customers/${c.id}/enrolment`, { packageId });
  return { customerId: c.id, name: c.name };
}
const collect = (customerId: string, kobo: string) => b.collect(worker, customerId, kobo);
const approve = async (collectionIds: string[], cashMinor: string) =>
  (await b.handIn(worker, collectionIds, cashMinor)) as unknown as Schemas['Remittance'];
/** A customer holding this much approved savings (no fee: an opening balance). */
async function saver(kobo: string) {
  const c = await customer();
  await api(owner, 'POST', `/v1/merchant/customers/${c.customerId}/opening-balances`, {
    wallet: 'savings',
    amountMinor: kobo,
    reason: 'From the old passbook',
  });
  return c;
}

async function shown(s: Scenario, customerId: string, wallets: { savings?: string; target?: string }) {
  await owner.goto(`/customers/${customerId}`);
  const region = section(owner, 'Savings');
  if (wallets.savings !== undefined)
    await expect(region).toContainText(`Savings balance${naira(wallets.savings)}`);
  if (wallets.target !== undefined)
    await expect(region).toContainText(`Target savings balance${naira(wallets.target)}`);
  s.check(true, `customer page shows savings ${wallets.savings ?? '-'} target ${wallets.target ?? '-'} kobo`);
}

/** The hand-in form for this file's agent with every waiting collection ticked and the cash typed. */
async function handInForm(page: Page, cashKobo: string) {
  await page.goto('/remittances');
  const form = section(page, 'Approve a hand-in');
  await form.getByRole('button', { name: 'Select all' }).click();
  await form.getByLabel('Cash counted (NGN)').fill(typed(cashKobo));
  await form.getByRole('button', { name: 'Review approval' }).click();
  return form;
}
const confirmHandIn = (form: Locator) => form.getByRole('button', { name: 'Confirm and approve' });
/** Nothing is left waiting, so the next scenario's ticks are its own. Cancelled, never deleted. */
async function clearWaiting() {
  const waiting = await listedOf<Schemas['Collection']>(
    `/v1/merchant/collections?status=recorded&agentMembershipId=${worker.membershipId}&limit=100`,
  );
  for (const item of waiting)
    await api(owner, 'POST', `/v1/merchant/collections/${item.collectionId}/cancellation`, {
      reason: 'Cleared between scenarios',
    });
}

/** A movement of savings on the customer's page, up to its confirmation. */
async function movement(
  page: Page,
  customerId: string,
  action: 'transfer' | 'savings' | 'target',
  kobo: string,
) {
  await page.goto(`/customers/${customerId}`);
  const region = section(page, 'Withdrawals and moves');
  await region.getByLabel('Action').selectOption(action);
  await region.getByLabel('Movement amount (NGN)').fill(typed(kobo));
  await region.getByRole('button', { name: 'Review movement' }).click();
  return {
    region,
    confirm: region.getByRole('button', {
      name: action === 'transfer' ? 'Confirm transfer' : 'Confirm withdrawal record',
    }),
  };
}
const movements = (customerId: string) =>
  listedOf<unknown>(`/v1/merchant/customers/${customerId}/savings/movements`);
/** A second browser of the same signed-in owner. */
async function secondBrowser() {
  return b.open({ storageState: await owner.context().storageState() });
}

test('money', async ({ browser, request, playwright }) => {
  test.setTimeout(30 * 60_000);
  const run = area('money');
  b = await newBusiness({ browser, request, playwright }, 'money');
  owner = b.page;
  worker = await b.join('agent', 'Money Agent', { kind: 'agent' });
  phone = await agentSession(await playwright.request.newContext(), worker);
  run.file('where-proven.md', WHERE);

  const scenario = (
    start: { id: string; title: string; start: string; expected: string },
    body: (s: Scenario) => Promise<void>,
  ) =>
    run.scenario(start, async (s) => {
      s.watch(owner);
      await clearWaiting();
      await body(s);
      await s.shot(owner, 'end');
    });

  // ── collections ──
  await scenario(
    {
      id: 'C-01',
      title: 'Percentage fee with kobo, approved on the page',
      start: 'a new customer on a 1.25% flexible package',
      expected: 'NGN 1,000.99 approved: fee NGN 12.51 (rounded down), balance NGN 988.48',
    },
    async (s) => {
      const pkg = await packageNamed('flexible', '50000', { feeRule: 'percentage', feeRateBp: 125 });
      const c = await customer(pkg.packageId);
      const before = await books(c.customerId);
      await collect(c.customerId, '100099');
      const form = await handInForm(owner, '100099');
      await confirmHandIn(form).click();
      await expect(owner.getByRole('status').filter({ hasText: 'Approved: 1 collection' })).toContainText(
        `cash ${naira('100099')}, fees ${naira('1251')}`,
      );
      s.check(true, 'the page says cash 100099 and fees 1251 kobo');
      await shown(s, c.customerId, { savings: '98848' });
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'C-02',
      title: 'Fixed package, first-contribution fee, several days at once',
      start: 'a new customer on a fixed NGN 1,000.50 package',
      expected:
        'three days accepted with a fee of one day; a part day and 32 days refused with nothing recorded',
    },
    async (s) => {
      const pkg = await packageNamed('fixed', '100050', { feeRule: 'first_contribution' });
      const c = await customer(pkg.packageId);
      const before = await books(c.customerId);
      const part = await phone.collect(c.customerId, '150000', randomUUID());
      s.check(part.status >= 400, `a part day is refused: ${part.status} ${part.code}`);
      const long = await phone.collect(c.customerId, String(100050 * 32), randomUUID());
      s.check(long.status >= 400, `32 days are refused: ${long.status} ${long.code}`);
      same(s, before, await books(c.customerId));
      const hand = await approve([await collect(c.customerId, '300150')], '300150');
      s.check(hand.feeTotal.amountMinor === '100050', `fee ${hand.feeTotal.amountMinor} kobo`);
      await shown(s, c.customerId, { savings: '200100' });
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'C-03',
      title: 'Flexible package, first-contribution fee',
      start: 'a new customer, two contributions in one hand-in',
      expected: 'the whole of one contribution is the fee and the other is saved in full',
    },
    async (s) => {
      const pkg = await packageNamed('flexible', '50001', { feeRule: 'first_contribution' });
      const c = await customer(pkg.packageId);
      const before = await books(c.customerId);
      const ids = [await collect(c.customerId, '50001'), await collect(c.customerId, '70003')];
      const fee = (await approve(ids, '120004')).feeTotal.amountMinor;
      s.check(fee === '50001' || fee === '70003', `fee ${fee} kobo`);
      await shown(s, c.customerId, { savings: String(120004 - Number(fee)) });
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'C-04',
      title: 'Cancel with a reason on the customer page, record again, approve',
      start: 'one collection of NGN 800.00 waiting',
      expected:
        'a reason is required; a double press cancels once; no money stays; only the second is approved',
    },
    async (s) => {
      const c = await customer();
      const before = await books(c.customerId);
      await collect(c.customerId, '80000');
      await owner.goto(`/customers/${c.customerId}`);
      const row = section(owner, 'Collections')
        .getByRole('row')
        .filter({ hasText: naira('80000') });
      await row.getByRole('button', { name: 'Cancel entry' }).click();
      await row.getByRole('button', { name: 'Confirm cancellation' }).click();
      await expect(row.getByRole('alert')).toContainText('Give the reason');
      s.check(true, 'no cancellation without a reason');
      await row.getByLabel('Reason').fill('Typed the wrong amount');
      await row.getByRole('button', { name: 'Confirm cancellation' }).dblclick();
      await expect(row).toContainText('Cancelled: Typed the wrong amount');
      same(s, before, await books(c.customerId));
      await approve([await collect(c.customerId, '85000')], '85000');
      await shown(s, c.customerId, { savings: '84150' });
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'C-05',
      title: 'A package change waits for the next cycle',
      start: 'a customer whose cycle has begun on a first-contribution package',
      expected: 'the page says it applies from the next cycle, and this cycle keeps the old terms',
    },
    async (s) => {
      const first = await packageNamed('flexible', '50000', { feeRule: 'first_contribution' });
      const next = await packageNamed('flexible', '50000', { feeRule: 'percentage', feeRateBp: 200 });
      const c = await customer(first.packageId);
      const before = await books(c.customerId);
      await approve([await collect(c.customerId, '60000')], '60000');
      await owner.goto(`/customers/${c.customerId}`);
      const enrolment = section(owner, 'Enrolment');
      await enrolment.getByLabel('Savings package').selectOption(next.packageId);
      await enrolment.getByRole('button', { name: 'Enrol' }).click();
      await expect(enrolment.getByRole('status')).toHaveText(
        'Saved. The package applies from the next cycle.',
      );
      s.check(true, 'the page says the next cycle');
      const fee = (await approve([await collect(c.customerId, '70000')], '70000')).feeTotal.amountMinor;
      s.check(fee === '0', `this cycle's second contribution is charged ${fee} kobo`);
      await shown(s, c.customerId, { savings: '70000' });
      moved(s, before, await books(c.customerId));
    },
  );

  // ── hand-ins ──
  await scenario(
    {
      id: 'H-01',
      title: 'Counted cash one kobo short and one kobo over',
      start: 'one collection of NGN 750.00 waiting',
      expected: 'both refused with nothing approved; the exact amount approves',
    },
    async (s) => {
      const c = await customer();
      await collect(c.customerId, '75000');
      const before = await books(c.customerId);
      for (const wrong of ['74999', '75001']) {
        const form = await handInForm(owner, wrong);
        await confirmHandIn(form).click();
        await expect(form.getByRole('alert')).toContainText('Nothing was approved');
        same(s, before, await books(c.customerId));
      }
      const form = await handInForm(owner, '75000');
      await confirmHandIn(form).click();
      await expect(owner.getByRole('status').filter({ hasText: 'Approved: 1 collection' })).toBeVisible();
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'H-02',
      title: 'A collection cancelled between the review and the confirmation',
      start: 'two collections ticked and reviewed',
      expected: 'the whole approval is refused, nothing moves, the page says why',
    },
    async (s) => {
      const c = await customer();
      await collect(c.customerId, '50000');
      const gone = await collect(c.customerId, '60000');
      const form = await handInForm(owner, '110000');
      await api(owner, 'POST', `/v1/merchant/collections/${gone}/cancellation`, { reason: 'Taken back' });
      const before = await books(c.customerId);
      await confirmHandIn(form).click();
      const refusal = owner.getByRole('alert').filter({ hasText: /\S/ }).first();
      await expect(refusal).toBeVisible();
      const said = await refusal.innerText();
      s.check(/nothing was approved|changed|no longer|awaiting/i.test(said), `the page says: ${said}`);
      same(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'H-03',
      title: 'Two approvers at the same moment',
      start: 'one collection, reviewed in two browsers',
      expected: 'approved once; cash and savings counted once',
    },
    async (s) => {
      const c = await customer();
      await collect(c.customerId, '60000');
      const before = await books(c.customerId);
      const other = await secondBrowser();
      const a = await handInForm(owner, '60000');
      const z = await handInForm(other, '60000');
      await Promise.all([confirmHandIn(a).click(), confirmHandIn(z).click()]);
      await expect.poll(async () => (await held(c.customerId)).awaitingConfirmation.amountMinor).toBe('0');
      const told = other.getByRole('alert').or(other.getByRole('status')).filter({ hasText: /\S/ }).first();
      await expect(told).toBeVisible();
      s.check(true, `the other approver is told: ${await told.innerText()}`);
      await s.shot(other, 'other-approver');
      const after = await books(c.customerId);
      s.check(
        BigInt(after.cash) - BigInt(before.cash) === 60000n,
        `cash rose ${before.cash} -> ${after.cash}`,
      );
      s.check(after.savings === '59400', `savings ${after.savings} kobo`);
      moved(s, before, after);
    },
  );

  // ── withdrawals and target savings ──
  await scenario(
    {
      id: 'W-01',
      title: 'One kobo above the balance, then exactly the balance',
      start: 'NGN 1,234.57 held',
      expected: 'the first is refused naming what is held; the second is paid and leaves zero',
    },
    async (s) => {
      const c = await saver('123457');
      const before = await books(c.customerId);
      const over = await movement(owner, c.customerId, 'savings', '123458');
      await over.confirm.click();
      await expect(over.region.getByRole('alert')).toContainText(
        `There is ${naira('123457')} in that wallet`,
      );
      same(s, before, await books(c.customerId));
      const whole = await movement(owner, c.customerId, 'savings', '123457');
      await whole.confirm.click();
      await expect(whole.region.getByRole('status')).toHaveText('Cash withdrawal recorded.');
      await shown(s, c.customerId, { savings: '0' });
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'W-02',
      title: 'Part payments, a move to target savings, a payout from it',
      start: 'NGN 5,000.00 held',
      expected: 'each step changes the two wallets and cash by its amount; more than target holds is refused',
    },
    async (s) => {
      const c = await saver('500000');
      const before = await books(c.customerId);
      for (const [action, kobo, savings, target] of [
        ['savings', '100001', '399999', '0'],
        ['savings', '99999', '300000', '0'],
        ['transfer', '200050', '99950', '200050'],
        ['target', '50', '99950', '200000'],
      ] as const) {
        const m = await movement(owner, c.customerId, action, kobo);
        await m.confirm.click();
        await expect(m.region.getByRole('status')).toBeVisible();
        await shown(s, c.customerId, { savings, target });
      }
      const over = await movement(owner, c.customerId, 'target', '200001');
      await over.confirm.click();
      await expect(over.region.getByRole('alert')).toContainText('in that wallet');
      const after = await books(c.customerId);
      s.check(BigInt(before.cash) - BigInt(after.cash) === 200050n, `cash ${before.cash} -> ${after.cash}`);
      s.check((await movements(c.customerId)).length === 4, 'four movements recorded');
      moved(s, before, after);
    },
  );

  await scenario(
    {
      id: 'W-03',
      title: 'Two payouts of the whole balance at once',
      start: 'NGN 900.00 held, two browsers',
      expected: 'one is recorded, the other refused; the balance is zero, not negative',
    },
    async (s) => {
      const c = await saver('90000');
      const before = await books(c.customerId);
      const other = await secondBrowser();
      const a = await movement(owner, c.customerId, 'savings', '90000');
      const z = await movement(other, c.customerId, 'savings', '90000');
      await Promise.all([a.confirm.click(), z.confirm.click()]);
      await expect(a.region.getByRole('status').or(a.region.getByRole('alert')).first()).toBeVisible();
      await expect(z.region.getByRole('status').or(z.region.getByRole('alert')).first()).toBeVisible();
      await s.shot(other, 'other-payer');
      const after = await books(c.customerId);
      s.check(after.savings === '0', `savings ${after.savings} kobo`);
      s.check(BigInt(before.cash) - BigInt(after.cash) === 90000n, `cash ${before.cash} -> ${after.cash}`);
      s.check((await movements(c.customerId)).length === 1, 'one movement recorded');
      moved(s, before, after);
    },
  );

  await scenario(
    {
      id: 'W-04',
      title: 'A withdrawal whose answer is lost, retried; another pressed twice',
      start: 'NGN 1,000.00 held',
      expected: 'the page says the outcome is unknown; the retry and the double press each record once',
    },
    async (s) => {
      const c = await saver('100000');
      const before = await books(c.customerId);
      let lost = false;
      await owner.route('**/withdrawals', async (route) => {
        if (lost) return route.continue();
        lost = true;
        await route.fetch();
        await route.abort('failed');
      });
      try {
        const m = await movement(owner, c.customerId, 'savings', '30000');
        await m.confirm.click();
        await expect(m.region.getByText('The outcome is unknown.', { exact: false })).toBeVisible();
        await s.shot(owner, 'unknown');
        await m.region.getByRole('button', { name: 'Retry the same request' }).click();
        await expect(m.region.getByRole('status')).toHaveText('Cash withdrawal recorded.');
      } finally {
        await owner.unroute('**/withdrawals');
      }
      const twice = await movement(owner, c.customerId, 'savings', '20000');
      await twice.confirm.dblclick();
      await expect(twice.region.getByRole('status')).toHaveText('Cash withdrawal recorded.');
      await shown(s, c.customerId, { savings: '50000' });
      s.check((await movements(c.customerId)).length === 2, 'two movements recorded');
      moved(s, before, await books(c.customerId));
    },
  );

  await scenario(
    {
      id: 'W-05',
      title: 'A payout with the keyboard alone',
      start: 'NGN 450.00 held',
      expected: 'Tab, arrows, typing and Enter reach the confirmation; it is recorded once',
    },
    async (s) => {
      const c = await saver('45000');
      const before = await books(c.customerId);
      await owner.goto(`/customers/${c.customerId}`);
      const region = section(owner, 'Withdrawals and moves');
      await expect(region.getByLabel('Action')).toBeEnabled();
      await region.getByLabel('Action').focus();
      await owner.keyboard.press('ArrowDown');
      await expect(region.getByLabel('Action')).toHaveValue('savings');
      await owner.keyboard.press('Tab');
      await owner.keyboard.type('450');
      await owner.keyboard.press('Enter');
      await expect(region.getByRole('group', { name: 'Confirm withdrawal record' })).toBeFocused();
      s.check(true, 'the review takes the focus');
      await owner.keyboard.press('Tab');
      await expect(region.getByRole('button', { name: 'Confirm withdrawal record' })).toBeFocused();
      await owner.keyboard.press('Enter');
      await expect(region.getByRole('status')).toHaveText('Cash withdrawal recorded.');
      await shown(s, c.customerId, { savings: '0' });
      moved(s, before, await books(c.customerId));
    },
  );

  // ── ledger and reports ──
  await scenario(
    {
      id: 'L-01',
      title: 'The entries behind everything above',
      start: 'the business after the scenarios above',
      expected: 'each kind of money event has its entry in the control account it belongs to',
    },
    async (s) => {
      const types = async (code: string) => [
        ...new Set((await statement(code)).items.map((l) => l.entryType)),
      ];
      for (const code of ['1200', '2100', '2110', '2190', '4100', '4110']) {
        const found = await types(code);
        s.check(found.length > 0, `${code}: ${found.join(', ')}`);
      }
    },
  );

  await scenario(
    {
      id: 'R-01',
      title: 'Date edges and empty results',
      start: 'entries dated today (Lagos) only',
      expected:
        'today holds them; January 2020 says there are none; a reversed range is refused; an old trial balance is empty',
    },
    async (s) => {
      await saver('1000');
      await owner.goto(`/ledger/accounts/${(await account('2100')).accountId}`);
      const view = async (from: string, to: string) => {
        await owner.getByLabel('From', { exact: true }).fill(from);
        await owner.getByLabel('To', { exact: true }).fill(to);
        await owner.getByRole('button', { name: 'View statement' }).click();
      };
      const results = section(owner, 'Statement results');
      await view(lagosDay(), lagosDay());
      await expect(results.getByRole('table', { name: 'Statement lines' })).toContainText(lagosDay());
      s.check(true, `today ${lagosDay()} holds the entries`);
      await view('2020-01-01', '2020-01-31');
      await expect(results).toContainText('No entries for this period.');
      await expect(results).toContainText('Closing balanceNGN 0.00');
      s.check(true, 'an empty period says so and closes at zero');
      await view(lagosDay(), lagosDay(-1));
      await expect(owner.getByRole('alert').filter({ hasText: 'start on or before the end' })).toBeVisible();
      s.check(true, 'a reversed range is refused on the page');
      await owner.goto('/ledger/reports');
      await owner.getByLabel('As of').fill('2020-01-31');
      await owner.getByRole('button', { name: 'View report' }).click();
      await expect(
        section(owner, 'Trial balance').getByRole('row').filter({ hasText: 'Total' }),
      ).toContainText('NGN 0.00NGN 0.00');
      s.check(true, 'a trial balance before the business totals zero on both sides');
    },
  );

  await scenario(
    {
      id: 'R-02',
      title: 'A statement longer than one page',
      start: '60 collections approved in one hand-in',
      expected: 'Show more reaches every line; the last running balance equals the closing balance',
    },
    async (s) => {
      const c = await customer();
      const ids: string[] = [];
      for (let n = 0; n < 60; n += 1) ids.push(await collect(c.customerId, '50000'));
      await approve(ids, String(60 * 50000));
      await owner.goto(`/ledger/accounts/${(await account('1200')).accountId}`);
      await owner.getByLabel('From', { exact: true }).fill(lagosDay(-90));
      await owner.getByLabel('To', { exact: true }).fill(lagosDay(1));
      await owner.getByRole('button', { name: 'View statement' }).click();
      const results = section(owner, 'Statement results');
      const rows = results.getByRole('table', { name: 'Statement lines' }).getByRole('row');
      await expect(rows.nth(1)).toBeVisible();
      const more = results.getByRole('button', { name: 'Show more' });
      let pages = 1;
      while (await more.isVisible()) {
        pages += 1;
        const had = await rows.count();
        await more.click();
        await expect.poll(() => rows.count()).toBeGreaterThan(had);
      }
      const last = naira(await closing('1200'));
      await expect(rows.last()).toContainText(last);
      await expect(results).toContainText(`Closing balance${last}`);
      s.check(
        pages > 1,
        `${(await rows.count()) - 1} lines over ${pages} pages, ending at the closing balance ${last}`,
      );
    },
  );

  await scenario(
    {
      id: 'R-03',
      title: 'Report totals equal the ledger',
      start: 'everything above',
      expected:
        'trial balance and balance sheet balance on screen; 2100 and 2110 equal the customers’ wallets; fee income equals the approved fees',
    },
    async (s) => {
      const people = await listedOf<{ customerId: string }>('/v1/merchant/customers?limit=100');
      let savings = 0n;
      let target = 0n;
      for (const person of people) {
        const wallets = await held(person.customerId);
        savings += BigInt(wallets.savings.amountMinor);
        target += BigInt(wallets.targetSavings.amountMinor);
      }
      s.check((await closing('2100')) === String(savings), `2100 against wallets ${savings} kobo`);
      s.check((await closing('2110')) === String(target), `2110 against target wallets ${target} kobo`);
      let fees = 0n;
      let cursor = '';
      do {
        const page = (await api(
          owner,
          'GET',
          `/v1/merchant/collections?status=approved&limit=100${cursor}`,
        )) as unknown as Schemas['CollectionList'];
        for (const item of page.items) fees += BigInt(item.fee?.amountMinor ?? '0');
        cursor = page.nextCursor ? `&cursor=${encodeURIComponent(page.nextCursor)}` : '';
      } while (cursor);
      const income = BigInt(await closing('4100')) + BigInt(await closing('4110'));
      s.check(income === fees, `fee income 4100 + 4110 = ${income} kobo, approved fees ${fees} kobo`);
      const trial = await trialBalance();
      await owner.goto('/ledger/reports');
      await owner.getByLabel('As of').fill(lagosDay());
      await owner.getByRole('button', { name: 'View report' }).click();
      await expect(
        section(owner, 'Trial balance').getByRole('row').filter({ hasText: 'Total' }),
      ).toContainText(`${naira(trial.totalDebit.amountMinor)}${naira(trial.totalCredit.amountMinor)}`);
      s.check(
        trial.totalDebit.amountMinor === trial.totalCredit.amountMinor,
        'trial balance totals on screen',
      );
      const sheet = (await api(
        owner,
        'GET',
        `/v1/merchant/reports/balance-sheet?asOf=${lagosDay()}`,
      )) as unknown as Schemas['BalanceSheet'];
      s.check(
        BigInt(sheet.assets.total.amountMinor) ===
          BigInt(sheet.liabilities.total.amountMinor) +
            BigInt(sheet.equity.total.amountMinor) +
            BigInt(sheet.currentEarnings.amountMinor),
        `balance sheet: assets ${sheet.assets.total.amountMinor} kobo`,
      );
    },
  );

  await reconcile(run, b, 'Z-99');
  await b.close();
  expect(run.faults()).toEqual([]);
});
