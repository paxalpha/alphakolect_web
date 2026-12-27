import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { call, enterSignIn, heading, section, setUpFactor, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { switchOnProducts } from './support/database';
import { agentSession, seed, type Seeded } from './support/demo';
import { API, mailedToken, person } from './support/synthetic';
import { lagosDay } from './support/date';

// What must not happen, on the built web app and API with synthetic data: a balance on screen that differs from the
// server's, money counted twice, a staff member doing what they may not, one business reaching another's records, and
// anything shown or done after a session has ended. One business is set up once and the tests share it, in order.

test.describe.configure({ mode: 'serial' });

type Savings = {
  savings: { amountMinor: string };
  awaitingConfirmation: { amountMinor: string };
};
type Collection = { collectionId: string; status: string; fee: { amountMinor: string } | null };
type Remittance = {
  cash: { amountMinor: string };
  feeTotal: { amountMinor: string };
  collectionCount: number;
};

let seeded: Seeded;
let context: BrowserContext;
/** The owner, signed in throughout. */
let owner: Page;
let agent: Awaited<ReturnType<typeof agentSession>>;
let ids: Awaited<ReturnType<typeof setUp>>;
let saver: { customerId: string; name: string };
let loanApplicationId: string;
let investmentApplicationId: string;

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  seeded = seed();
  switchOnProducts(seeded.owner.email);
  context = await browser.newContext();
  owner = await context.newPage();
  await signIn(owner, seeded.owner, seeded.business);
  ids = await setUp(owner, seeded.agent.email);
  saver = await enrolledCustomer(owner, ids);
  agent = await agentSession(await playwright.request.newContext(), seeded.agent);

  // A loan application of this business, for the other business to fail to reach.
  const product = await call(owner, 'POST', '/v1/merchant/loan-products', {
    name: 'Synthetic loan',
    interestRateBp: 1000,
    frequency: 'weekly',
    installments: 4,
    chargeMinor: '0',
    minPrincipalMinor: '1000',
    maxPrincipalMinor: '1000000',
  });
  expect(product.status).toBe(201);
  const application = await call(
    owner,
    'POST',
    `/v1/merchant/customers/${saver.customerId}/loan-applications`,
    { productId: (product.body as { productId: string }).productId, principalMinor: '100000' },
    { idempotencyKey: randomUUID() },
  );
  expect(application.status).toBe(201);
  loanApplicationId = (application.body as { applicationId: string }).applicationId;

  const plan = await call(owner, 'POST', '/v1/merchant/investment-products', {
    name: 'Synthetic plan',
    rateBp: 1000,
    termDays: 90,
    minPrincipalMinor: '1000',
    maxPrincipalMinor: '1000000',
  });
  expect(plan.status).toBe(201);
  const investment = await call(
    owner,
    'POST',
    `/v1/merchant/customers/${saver.customerId}/investment-applications`,
    { productId: (plan.body as { productId: string }).productId, principalMinor: '100000' },
    { idempotencyKey: randomUUID() },
  );
  expect(investment.status).toBe(201);
  investmentApplicationId = (investment.body as { applicationId: string }).applicationId;
});

test.afterAll(async () => {
  await context?.close();
});

async function record(customerId: string, amountMinor: string) {
  const recorded = await agent.collect(customerId, amountMinor, randomUUID());
  expect(recorded.status).toBe(201);
  return recorded.collectionId!;
}

async function savingsOf(customerId: string) {
  const answer = await call(owner, 'GET', `/v1/merchant/customers/${customerId}/savings`);
  expect(answer.status).toBe(200);
  const { savings, awaitingConfirmation } = answer.body as Savings;
  return { savings: savings.amountMinor, awaiting: awaitingConfirmation.amountMinor };
}

const collectionsOf = (customerId: string) =>
  listed<Collection>(owner, `/v1/merchant/collections?customerId=${customerId}`);
const remittances = () => listed<Remittance>(owner, '/v1/merchant/remittances');
const statusOf = async (collectionId: string) =>
  (await collectionsOf(saver.customerId)).find((item) => item.collectionId === collectionId)?.status;

/** The remittance screen with every waiting collection chosen and the cash typed, one press from approval. */
async function review(page: Page, cash: string) {
  await page.goto('/remittances');
  await expect(page.getByRole('checkbox').first()).toBeVisible();
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.getByLabel(/Cash counted/).fill(cash);
  await page.getByRole('button', { name: 'Review approval' }).click();
  await expect(page.getByRole('button', { name: 'Confirm and approve' })).toBeEnabled();
}

const confirm = (page: Page) => page.getByRole('button', { name: 'Confirm and approve' });
const approved = (page: Page) => page.getByRole('status').filter({ hasText: 'Approved:' });

test('after approval the balances, fees and totals on screen are the server’s', async () => {
  const first = await record(saver.customerId, '100000');
  const second = await record(saver.customerId, '60000');
  const mistake = await record(saver.customerId, '55000');
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '0', awaiting: '215000' });

  await owner.goto(`/customers/${saver.customerId}`);
  const entry = section(owner, 'Collections').getByRole('row').filter({ hasText: 'NGN 550.00' });
  await entry.getByRole('button', { name: 'Cancel entry' }).click();
  await entry.getByLabel('Reason').fill('Synthetic: entered twice');
  await entry.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(entry).toContainText('Cancelled: Synthetic: entered twice');
  await expect(section(owner, 'Savings')).toContainText('Recorded, awaiting approvalNGN 1,600.00');
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '0', awaiting: '160000' });
  expect(await statusOf(mistake)).toBe('cancelled');

  await review(owner, '1,600');
  await confirm(owner).click();
  await expect(approved(owner)).toContainText('2 collection(s), cash NGN 1,600.00, fees NGN 16.00');

  // The server: 1% of each collection taken as its fee, the rest credited, nothing left waiting.
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '158400', awaiting: '0' });
  const held = await collectionsOf(saver.customerId);
  const feeOf = (collectionId: string) =>
    held.find((item) => item.collectionId === collectionId)?.fee?.amountMinor;
  expect([feeOf(first), feeOf(second)]).toEqual(['1000', '600']);
  const [handIn] = await remittances();
  expect([handIn!.cash.amountMinor, handIn!.feeTotal.amountMinor, handIn!.collectionCount]).toEqual([
    '160000',
    '1600',
    2,
  ]);

  // The screens say the same.
  const past = section(owner, 'Past remittances').getByRole('row').filter({ hasText: 'NGN 1,600.00' });
  await expect(past).toContainText('NGN 16.00');
  await owner.goto(`/customers/${saver.customerId}`);
  await expect(section(owner, 'Savings')).toContainText('Savings balanceNGN 1,584.00');
  await expect(section(owner, 'Savings')).toContainText('Recorded, awaiting approvalNGN 0.00');
  const rows = section(owner, 'Collections').getByRole('row');
  await expect(rows.filter({ hasText: 'NGN 1,000.00' })).toContainText('NGN 10.00');
  await expect(rows.filter({ hasText: 'NGN 600.00' })).toContainText('NGN 6.00');
});

test('a collection handed in twice is recorded once', async () => {
  const before = (await collectionsOf(saver.customerId)).length;
  const key = randomUUID();

  // Both at once: one records it; the other is given the same answer or told to wait.
  const together = await Promise.all([
    agent.collect(saver.customerId, '70000', key),
    agent.collect(saver.customerId, '70000', key),
  ]);
  const accepted = together.filter((answer) => answer.status === 201);
  expect(accepted.length).toBeGreaterThan(0);
  for (const answer of together)
    if (answer.status !== 201) expect(answer.code).toBe('IDEMPOTENCY_IN_PROGRESS');

  const retried = await agent.collect(saver.customerId, '70000', key);
  expect(retried.status).toBe(201);
  expect(new Set([...accepted, retried].map((answer) => answer.collectionId)).size).toBe(1);

  const changed = await agent.collect(saver.customerId, '80000', key);
  expect([changed.status, changed.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);

  expect(await collectionsOf(saver.customerId)).toHaveLength(before + 1);
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '158400', awaiting: '70000' });
});

test('an approval pressed twice, from two tabs or sent twice at once happens once', async () => {
  const count = (await remittances()).length;

  // The same button twice: one request leaves the browser.
  let sent = 0;
  const counting = (request: { method(): string; url(): string }) => {
    if (request.method() === 'POST' && request.url().endsWith('/v1/merchant/remittances')) sent += 1;
  };
  owner.on('request', counting);
  await review(owner, '700');
  await confirm(owner).dblclick();
  await expect(approved(owner)).toContainText('1 collection(s), cash NGN 700.00');
  await expect(owner.getByText('No collections are awaiting approval.')).toBeVisible();
  owner.off('request', counting);
  expect(sent).toBe(1);

  // A second tab still showing the confirmation, after the first has approved.
  await record(saver.customerId, '80000');
  const other = await context.newPage();
  await review(owner, '800');
  await review(other, '800');
  await confirm(owner).click();
  await expect(approved(owner)).toContainText('1 collection(s), cash NGN 800.00');
  await confirm(other).click();
  await expect(other.getByRole('alert').filter({ hasText: 'changed in the meantime' })).toBeVisible();
  await expect(approved(other)).toHaveCount(0);
  await other.close();

  // The same approval twice at once, as no screen would send it.
  const raced = await record(saver.customerId, '90000');
  const body = { agentMembershipId: ids.agentMembershipId, collectionIds: [raced], cashMinor: '90000' };
  const answers = await Promise.all([
    call(owner, 'POST', '/v1/merchant/remittances', body),
    call(owner, 'POST', '/v1/merchant/remittances', body),
  ]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);

  expect(await remittances()).toHaveLength(count + 3);
  // 1584.00 and then 693.00, 792.00 and 891.00 after the 1% fee.
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '396000', awaiting: '0' });
});

test('creates, renames, archives and restores a branch', async () => {
  const originalName = 'Synthetic South branch';
  const name = 'Synthetic South office';
  await owner.getByRole('link', { name: 'Branches', exact: true }).click();
  await expect(heading(owner, 'Branches')).toBeVisible();
  await owner.getByLabel('Name of a new branch').fill(originalName);
  await owner.getByRole('button', { name: 'Add the branch' }).click();
  await expect(owner.getByRole('status').filter({ hasText: `Branch ${originalName} added.` })).toBeVisible();
  await owner.getByRole('link', { name: originalName, exact: true }).click();
  await expect(heading(owner, originalName)).toBeVisible();
  await owner.getByRole('button', { name: 'Rename branch' }).click();
  await owner.getByLabel('Branch name', { exact: true }).fill(name);
  await owner.getByRole('button', { name: 'Save branch name' }).click();
  await expect(heading(owner, name)).toBeVisible();

  await owner.getByRole('button', { name: 'Archive branch', exact: true }).click();
  const archive = owner.getByRole('group', { name: 'Archive branch', exact: true });
  await expect(archive).toContainText('staff restricted to this branch');
  await archive.getByRole('button', { name: 'Cancel' }).click();
  await expect(owner.getByText('Active', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: 'Archive branch', exact: true }).click();
  await archive.getByRole('button', { name: 'Confirm archive' }).click();
  await expect(owner.getByText('Archived', { exact: true })).toBeVisible();
  await owner.getByRole('link', { name: 'All branches', exact: true }).click();
  await expect(owner.getByRole('listitem').filter({ hasText: name })).toContainText('(archived)');

  await owner.goto('/customers/new');
  const activeBranches = owner.getByLabel('Branch');
  await expect(activeBranches.getByRole('option').first()).toBeAttached();
  await expect(activeBranches.getByRole('option', { name, exact: true })).toHaveCount(0);

  await owner.getByRole('link', { name: 'Branches', exact: true }).click();
  await owner.getByRole('link', { name, exact: true }).click();
  await owner.getByRole('button', { name: 'Restore branch', exact: true }).click();
  await owner.getByRole('button', { name: 'Confirm restore' }).click();
  await expect(owner.getByText('Active', { exact: true })).toBeVisible();

  await owner.goto('/customers/new');
  await expect(owner.getByLabel('Branch').getByRole('option', { name, exact: true })).toBeAttached();
});

test('a staff member is offered, shown and allowed only what their role permits', async ({
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const waiting = await record(saver.customerId, '50000');

  const clerk = person('clerk');
  const role = await call(owner, 'POST', '/v1/merchant/roles', { name: 'Clerk' });
  expect(role.status).toBe(201);
  const permissions = `/v1/merchant/roles/${(role.body as { roleId: string }).roleId}/permissions`;
  const allow = async (...granted: string[]) =>
    expect((await call(owner, 'PUT', permissions, { permissions: granted })).status).toBe(200);
  await allow('merchant.customers.read');
  const invited = await call(owner, 'POST', '/v1/merchant/invitations', {
    email: clerk.email,
    kind: 'staff',
    roleId: (role.body as { roleId: string }).roleId,
  });
  expect(invited.status).toBe(201);
  const joined = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, clerk.email, 'set-password'), password: clerk.password },
  });
  expect(joined.status()).toBe(204);

  const theirs = await browser.newContext();
  const page = await theirs.newPage();
  await signIn(page, clerk, seeded.business);
  const refused = page.getByRole('alert').filter({ hasText: 'not allowed' });

  // Customers may be looked at, and nothing else.
  await page.goto('/customers');
  await expect(page.getByRole('link', { name: saver.name })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add a customer' })).toHaveCount(0);
  await page.goto('/customers/new');
  await expect(refused.first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save customer' })).toHaveCount(0);
  await page.goto(`/customers/${saver.customerId}`);
  await expect(heading(page, saver.name)).toBeVisible();
  for (const name of ['Savings', 'Enrolment', 'Collections', 'Withdrawals and moves'])
    await expect(section(page, name)).toHaveCount(0);
  await page.goto('/collections');
  await expect(refused.first()).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(0);
  await page.goto('/remittances');
  await expect(refused.first()).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Remittances' }),
  ).toHaveCount(0);
  await expect(section(page, 'Approve a hand-in')).toHaveCount(0);
  await expect(page.getByRole('row')).toHaveCount(0);

  // Approval authority alone gives no access to the records needed by the browser workflow.
  await allow('merchant.remittances.approve');
  await enterSignIn(page, clerk);
  await setUpFactor(page);
  await page.goto('/remittances');
  await expect(refused.first()).toContainText('Ask a business owner for savings read permission');
  await expect(section(page, 'Approve a hand-in')).toHaveCount(0);
  for (const path of ['/v1/merchant/collections?status=recorded', '/v1/merchant/remittances']) {
    expect((await call(page, 'GET', path)).status).toBe(403);
  }

  // May also read savings: sees them, and still can change nothing.
  await allow(
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.ledger.read',
    'merchant.branches.read',
  );
  await page.goto(`/customers/${saver.customerId}`);
  await expect(section(page, 'Savings')).toContainText('Savings balanceNGN 3,960.00');
  await expect(section(page, 'Enrolment')).toHaveCount(0);
  await expect(section(page, 'Collections').getByRole('row').filter({ hasText: 'NGN 500.00' })).toContainText(
    'Awaiting approval',
  );
  await expect(page.getByRole('button', { name: 'Cancel entry' })).toHaveCount(0);
  await page.goto('/remittances');
  await expect(section(page, 'Past remittances').getByRole('row').first()).toBeVisible();
  await expect(section(page, 'Approve a hand-in')).toHaveCount(0);

  await page.goto('/ledger');
  await expect(page.getByRole('table', { name: 'Chart of accounts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add account', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Post journal entry', exact: true })).toHaveCount(0);
  await page.goto('/ledger/entries/new');
  await expect(
    page.getByRole('status').filter({ hasText: 'Your role does not allow posting' }),
  ).toBeVisible();
  await page.goto('/branches');
  await expect(heading(page, 'Branches')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add the branch' })).toHaveCount(0);
  await page.goto(`/branches/${ids.branchId}`);
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rename branch' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive branch' })).toHaveCount(0);

  // Whatever the screens offer, the server refuses.
  const attempts = [
    ['PATCH', `/v1/merchant/branches/${ids.branchId}`, { status: 'archived' }],
    [
      'POST',
      '/v1/merchant/customers',
      { branchId: ids.branchId, fullName: 'Synthetic Refused', phone: '+2348200000001' },
    ],
    ['PUT', `/v1/merchant/customers/${saver.customerId}/enrolment`, { packageId: ids.packageId }],
    ['POST', `/v1/merchant/collections/${waiting}/cancellation`, { reason: 'Synthetic: refused' }],
    [
      'POST',
      '/v1/merchant/remittances',
      { agentMembershipId: ids.agentMembershipId, collectionIds: [waiting], cashMinor: '50000' },
    ],
    ['POST', '/v1/merchant/roles', { name: 'Synthetic refused' }],
    ['POST', '/v1/merchant/ledger/accounts', { code: '6912', name: 'Synthetic refused', type: 'expense' }],
  ] as const;
  for (const [method, path, body] of attempts) {
    const answer = await call(page, method, path, body);
    expect([path, answer.status]).toEqual([path, 403]);
  }

  await allow('merchant.savings.read', 'merchant.remittances.approve');
  await page.goto('/remittances');
  await expect(
    section(page, 'Approve a hand-in').getByRole('checkbox', { name: /NGN 500\.00/ }),
  ).toBeVisible();
  await section(page, 'Past remittances').getByRole('button', { name: 'Review hand-in' }).first().click();
  const evidence = section(page, 'Hand-in reconciliation');
  await expect(evidence.getByRole('table', { name: 'Linked collections' })).toBeVisible();
  await expect(evidence.getByRole('link', { name: 'Review Cash at office statement' })).toHaveCount(0);
  await expect(evidence.getByRole('link', { name: saver.name })).toHaveCount(0);
  expect((await call(page, 'GET', `/v1/merchant/customers/${saver.customerId}`)).status).toBe(403);
  const accounts = await listed<{ accountId: string; code: string }>(owner, '/v1/merchant/ledger/accounts');
  const cashAccount = accounts.find((account) => account.code === '1200')!;
  const statementPath = `/v1/merchant/ledger/accounts/${cashAccount.accountId}/statement?from=2020-01-01&to=2099-12-31`;
  const statement = await call(owner, 'GET', statementPath);
  expect(statement.status).toBe(200);
  const entry = (statement.body as { items: { entryId: string }[] }).items[0]!;
  expect((await call(page, 'GET', statementPath)).status).toBe(403);
  expect((await call(page, 'GET', `/v1/merchant/ledger/entries/${entry.entryId}`)).status).toBe(403);
  await theirs.close();
  expect(await statusOf(waiting)).toBe('recorded');
});

test('composes the ledger read, manage, and post permissions in the browser', async ({ page, request }) => {
  const read = 'merchant.ledger.read';
  const manage = 'merchant.ledger.manage';
  const post = 'merchant.ledger.post';
  const clerk = person('ledger-clerk');
  const role = await call(owner, 'POST', '/v1/merchant/roles', { name: 'Ledger clerk' });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  const grantsPath = `/v1/merchant/roles/${roleId}/permissions`;
  const grant = async (permissions: string[]) =>
    expect((await call(owner, 'PUT', grantsPath, { permissions })).status).toBe(200);

  await grant([manage]);
  const invited = await call(owner, 'POST', '/v1/merchant/invitations', {
    email: clerk.email,
    kind: 'staff',
    roleId,
  });
  expect(invited.status).toBe(201);
  const joined = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, clerk.email, 'set-password'), password: clerk.password },
  });
  expect(joined.status()).toBe(204);
  await enterSignIn(page, clerk);
  await setUpFactor(page);
  await expect(heading(page, seeded.business)).toBeVisible();

  const chart = await listed<{ accountId: string; code: string }>(owner, '/v1/merchant/ledger/accounts');
  const cash = chart.find((account) => account.code === '1200')!;
  const equity = chart.find((account) => account.code === '3100')!;
  const manual = await call(
    owner,
    'POST',
    '/v1/merchant/ledger/entries',
    {
      effectiveDate: lagosDay(-1),
      narrative: 'Synthetic permission fixture',
      lines: [
        { accountId: cash.accountId, side: 'debit', amountMinor: '100' },
        { accountId: equity.accountId, side: 'credit', amountMinor: '100' },
      ],
    },
    { idempotencyKey: randomUUID() },
  );
  expect(manual.status).toBe(201);
  const journal = `/ledger/entries/${(manual.body as { entryId: string }).entryId}`;

  const cases: Array<[string, string[]]> = [
    ['Read only', [read]],
    ['Manage only', [manage]],
    ['Read and manage', [read, manage]],
    ['Post only', [post]],
    ['Read and post', [read, post]],
  ];
  const ledgerReads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path.startsWith('/v1/merchant/ledger/')) ledgerReads.push(path);
  });

  for (const [name, permissions] of cases) {
    await test.step(name, async () => {
      await grant(permissions);
      const canRead = permissions.includes(read);
      const canManage = permissions.includes(manage);
      const canPost = permissions.includes(post);
      const add = page.getByRole('button', { name: 'Add account', exact: true });
      const postEntry = page.getByRole('link', { name: 'Post journal entry', exact: true });
      const missingRead = page
        .getByRole('status')
        .filter({ hasText: 'Ask a business owner for ledger read permission' });
      ledgerReads.length = 0;
      await page.getByRole('link', { name: 'Ledger', exact: true }).click();
      if (!canRead) {
        await expect(missingRead).toBeVisible();
        await expect(page.getByRole('table', { name: 'Chart of accounts' })).toHaveCount(0);
        await expect(add).toHaveCount(0);
        await expect(postEntry).toHaveCount(0);
        for (const url of ['/ledger/entries/new', journal]) {
          await page.goto(url);
          await expect(missingRead).toBeVisible();
        }
        expect(ledgerReads).toEqual([]);
        return;
      }

      await expect(page.getByRole('table', { name: 'Chart of accounts' })).toBeVisible();
      await expect(add).toHaveCount(canManage ? 1 : 0);
      await expect(postEntry).toHaveCount(canPost ? 1 : 0);
      if (canManage) {
        await add.click();
        await expect(page.getByLabel('Code', { exact: true })).toBeEnabled();
      }

      await page.goto('/ledger/entries/new');
      if (canPost) {
        const firstLine = page.getByRole('group', { name: 'Line 1', exact: true });
        await expect(firstLine.getByRole('combobox', { name: 'Account', exact: true })).toBeEnabled();
      } else {
        await expect(
          page.getByRole('status').filter({ hasText: 'journal posting permission' }),
        ).toBeVisible();
      }
      await page.goto(journal);
      await expect(section(page, 'Journal entry details')).toContainText('Synthetic permission fixture');
      const reversal = page.getByRole('button', { name: 'Review reversal', exact: true });
      if (canPost) await expect(reversal).toBeEnabled();
      else await expect(reversal).toHaveCount(0);
    });
  }
});

test('another business reaches none of this one’s records, whatever ids it uses', async ({ browser }) => {
  test.setTimeout(90_000);
  const waiting = (await collectionsOf(saver.customerId)).find((item) => item.status === 'recorded')!;
  const before = await savingsOf(saver.customerId);

  const stranger = seed();
  const theirs = await browser.newContext();
  const page = await theirs.newPage();
  await signIn(page, stranger.owner, stranger.business);
  const own = await setUp(page, stranger.agent.email);

  // Every screen of the journey: this business's customer is nowhere, by address or in a list.
  await page.goto(`/customers/${saver.customerId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await expect(page.getByText(saver.name)).toHaveCount(0);
  await expect(section(page, 'Savings')).toHaveCount(0);
  await page.goto('/customers');
  await expect(page.getByText('No customers yet.')).toBeVisible();
  await page.getByLabel('Search').fill(saver.name);
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByText('No customer matches this search.')).toBeVisible();
  await page.goto('/collections');
  await expect(page.getByText('No collections to show.')).toBeVisible();
  await page.goto('/remittances');
  await expect(page.getByText('No collections are awaiting approval.')).toBeVisible();
  await expect(page.getByText('No remittances yet.')).toBeVisible();

  // A business never switched on is offered neither loans nor investments: not in the menu, not on a customer's page,
  // and not by address. Checked here because this owner is already signed in (the sign-in limit is per address).
  const newcomer = await enrolledCustomer(page, own);
  await page.goto(`/customers/${newcomer.customerId}`);
  await expect(section(page, 'Savings')).toBeVisible();
  for (const product of ['Loans', 'Investments']) {
    await expect(page.getByRole('link', { name: product, exact: true })).toHaveCount(0);
    await expect(section(page, product)).toHaveCount(0);
  }
  for (const product of ['loans', 'investments']) {
    await page.goto(`/${product}`);
    await expect(page.getByRole('alert').filter({ hasText: `not allowed to view ${product}` })).toBeVisible();
  }
  // Switched on, as an operator does, the same session is offered both.
  switchOnProducts(stranger.owner.email);
  await page.goto(`/customers/${newcomer.customerId}`);
  for (const product of ['Loans', 'Investments']) {
    await expect(page.getByRole('link', { name: product, exact: true })).toBeVisible();
    await expect(section(page, product)).toBeVisible();
  }

  await page.goto(`/branches/${ids.branchId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rename branch' })).toHaveCount(0);
  expect(
    (await call(page, 'PATCH', `/v1/merchant/branches/${ids.branchId}`, { status: 'archived' })).status,
  ).toBe(404);
  await page.goto(`/agents/${ids.agentMembershipId}`);
  await expect(page.getByText('Agent not found.', { exact: true })).toBeVisible();
  await expect(section(page, 'Agent membership')).toHaveCount(0);
  await expect(section(page, 'Agent activity')).toHaveCount(0);

  await page.goto(`/loans/${loanApplicationId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await page.goto('/loans');
  await expect(page.getByText('No loan applications yet.')).toBeVisible();

  // The same ids sent to the server.
  const loan = `/v1/merchant/loan-applications/${loanApplicationId}`;
  expect((await call(page, 'GET', loan)).status).toBe(404);
  expect(
    (await call(page, 'POST', `${loan}/decision`, { decision: 'approved', reason: 'Synthetic' })).status,
  ).toBe(404);
  await page.goto(`/investments/${investmentApplicationId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await page.goto('/investments');
  await expect(page.getByText('No investment applications yet.')).toBeVisible();
  const invested = `/v1/merchant/investment-applications/${investmentApplicationId}`;
  expect((await call(page, 'GET', invested)).status).toBe(404);
  expect(
    (await call(page, 'POST', `${invested}/decision`, { decision: 'approved', reason: 'Synthetic' })).status,
  ).toBe(404);
  expect((await call(page, 'GET', `/v1/merchant/members/${ids.agentMembershipId}`)).status).toBe(404);
  const customer = `/v1/merchant/customers/${saver.customerId}`;
  for (const path of [customer, `${customer}/savings`, `${customer}/savings/movements`])
    expect([path, (await call(page, 'GET', path)).status]).toEqual([path, 404]);
  for (const path of [
    `/v1/merchant/collections?customerId=${saver.customerId}`,
    `/v1/merchant/collections?agentMembershipId=${ids.agentMembershipId}`,
    `/v1/merchant/remittances?agentMembershipId=${ids.agentMembershipId}`,
  ])
    expect(await listed(page, path)).toEqual([]);

  const handIn = { collectionIds: [waiting.collectionId], cashMinor: '50000' };
  const planted = { fullName: 'Synthetic Planted', phone: '+2348200000002' };
  const attempts = [
    ['PATCH', customer, { fullName: 'Synthetic Taken' }],
    ['PUT', `${customer}/enrolment`, { packageId: own.packageId }],
    ['POST', `/v1/merchant/collections/${waiting.collectionId}/cancellation`, { reason: 'Synthetic' }],
    ['POST', '/v1/merchant/remittances', { ...handIn, agentMembershipId: ids.agentMembershipId }],
    ['POST', '/v1/merchant/remittances', { ...handIn, agentMembershipId: own.agentMembershipId }],
    ['POST', '/v1/merchant/customers', { ...planted, branchId: ids.branchId }],
    [
      'POST',
      '/v1/merchant/customers',
      { ...planted, branchId: own.branchId, agentMembershipId: ids.agentMembershipId },
    ],
  ] as const;
  for (const [method, path, body] of attempts) {
    const answer = await call(page, method, path, body);
    expect([404, 422], `${method} ${path} answered ${answer.status}`).toContain(answer.status);
  }
  expect(await listed(page, '/v1/merchant/customers')).toEqual([]);
  await theirs.close();

  expect(await savingsOf(saver.customerId)).toEqual(before);
  expect(await statusOf(waiting.collectionId)).toBe('recorded');
  const kept = await call(owner, 'GET', customer);
  expect((kept.body as { fullName: string }).fullName).toBe(saver.name);
});

// The first loan and investment journeys. They live here to share this file's signed-in owner: every further sign-in
// counts against the per-IP limit of a browser shard.
test('loans and investments are applied for by one person and approved by another, within their branch', async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const borrower = await enrolledCustomer(owner, ids);

  // The owner sets the terms on screen.
  await owner.goto('/loans');
  const products = section(owner, 'Loan products');
  await products.getByLabel('Product name').fill('Market loan');
  await products.getByLabel('Interest for the whole loan (%)').fill('10');
  await products.getByLabel('Number of repayments').fill('4');
  await products.getByLabel('Lowest amount (NGN)').fill('1000');
  await products.getByLabel('Highest amount (NGN)').fill('500000');
  await products.getByRole('button', { name: 'Add product' }).click();
  await expect(products.getByRole('cell', { name: 'Market loan', exact: true })).toBeVisible();

  await owner.goto('/investments');
  const plans = section(owner, 'Investment products');
  await plans.getByLabel('Product name').fill('Market plan');
  await plans.getByLabel('Return for the whole term (%)').fill('10');
  await plans.getByLabel('Term (days)').fill('90');
  await plans.getByLabel('Lowest amount (NGN)').fill('1000');
  await plans.getByLabel('Highest amount (NGN)').fill('500000');
  await plans.getByRole('button', { name: 'Add product' }).click();
  await expect(plans.getByRole('cell', { name: 'Market plan', exact: true })).toBeVisible();

  const clerk = person('loan-clerk');
  const role = await call(owner, 'POST', '/v1/merchant/roles', { name: 'Loan clerk' });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  const permissions = [
    'merchant.customers.read',
    'merchant.loans.read',
    'merchant.loans.apply',
    'merchant.investments.read',
    'merchant.investments.apply',
  ];
  expect((await call(owner, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions })).status).toBe(
    200,
  );
  const invited = await call(owner, 'POST', '/v1/merchant/invitations', {
    email: clerk.email,
    kind: 'staff',
    roleId,
  });
  expect(invited.status).toBe(201);
  const joined = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, clerk.email, 'set-password'), password: clerk.password },
  });
  expect(joined.status()).toBe(204);

  // The clerk submits; they are not offered a decision and the server refuses one.
  const theirs = await browser.newContext();
  const page = await theirs.newPage();
  await signIn(page, clerk, seeded.business);
  await page.goto(`/customers/${borrower.customerId}`);
  const loans = section(page, 'Loans');
  await loans
    .getByLabel('Loan product')
    .selectOption({ label: 'Market loan (NGN 1,000.00 to NGN 500,000.00)' });
  await loans.getByLabel('Amount (NGN)').fill('100,000');
  await loans.getByRole('button', { name: 'Submit application' }).click();
  await expect(loans.getByRole('status')).toContainText('NGN 100,000.00 in 4 repayments');
  await loans.getByRole('link', { name: 'Open' }).click();
  await expect(page.getByRole('cell', { name: 'NGN 27,500.00' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const applicationId = page.url().split('/').pop()!;
  const decision = { decision: 'approved', reason: 'Synthetic' };
  expect(
    (await call(page, 'POST', `/v1/merchant/loan-applications/${applicationId}/decision`, decision)).status,
  ).toBe(403);

  // The owner approves it on screen.
  await owner.goto(`/loans/${applicationId}`);
  await expect(owner.getByRole('heading', { name: 'Schedule preview' })).toBeVisible();
  await owner.getByLabel(/^Reason/).fill('Known trader');
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByText('Approved', { exact: true })).toBeVisible();

  // The owner opens the loan and records the money as handed over; the books need the cash first.
  const accounts = (await call(owner, 'GET', '/v1/merchant/ledger/accounts')).body.items as Array<{
    accountId: string;
    code: string;
  }>;
  const account = (code: string) => accounts.find((a) => a.code === code)!.accountId;
  const cash = await call(
    owner,
    'POST',
    '/v1/merchant/ledger/entries',
    {
      effectiveDate: new Date(Date.now() + 3_600_000).toISOString().slice(0, 10), // Lagos is UTC+1.
      narrative: 'Synthetic cash brought in',
      lines: [
        { accountId: account('1200'), side: 'debit', amountMinor: '10000000' },
        { accountId: account('3000'), side: 'credit', amountMinor: '10000000' },
      ],
    },
    { idempotencyKey: `e2e-loan-cash-${Date.now()}` },
  );
  expect(cash.status).toBe(201);
  const loan = section(owner, 'Loan');
  await loan.getByRole('button', { name: 'Review opening' }).click();
  await loan.getByRole('button', { name: 'Open the loan' }).click();
  await expect(loan.getByText('Waiting for the money to be handed over')).toBeVisible();
  await loan.getByRole('button', { name: 'Review disbursement' }).click();
  await loan.getByRole('button', { name: 'Record the money as handed over' }).click();
  await expect(loan.getByText('Money handed over', { exact: true })).toBeVisible();
  await expect(loan.getByRole('cell', { name: 'NGN 27,500.00' })).toHaveCount(4);

  // A part repayment in cash pays the oldest instalment first; with nobody else to confirm, the owner reverses it.
  const repayment = section(owner, 'Record a repayment');
  await repayment.getByLabel('Amount (NGN)').fill('10,000');
  await repayment.getByRole('button', { name: 'Review repayment' }).click();
  await repayment.getByRole('button', { name: 'Record the repayment' }).click();
  await expect(loan.getByText('NGN 100,000.00', { exact: true })).toBeVisible();
  await expect(loan.getByRole('table', { name: 'Repayments made' })).toContainText('NGN 10,000.00');
  const undo = section(owner, 'Reverse the newest repayment');
  await undo.getByLabel('Why it must be reversed').fill('Recorded on the wrong customer');
  await undo.getByRole('button', { name: 'Review request' }).click();
  await undo.getByRole('button', { name: 'Ask to reverse' }).click();
  await undo.getByRole('button', { name: 'Review reversal' }).click();
  await undo.getByRole('button', { name: 'Confirm reversal' }).click();
  await expect(loan.getByText('NGN 110,000.00', { exact: true })).toBeVisible();

  // In default, then written off; the write-off and the default are both undone.
  const marking = section(owner, 'Mark as defaulted');
  await marking.getByLabel('Why it is in default').fill('No payment since it was due');
  await marking.getByRole('button', { name: 'Review default' }).click();
  await marking.getByRole('button', { name: 'Mark the loan as defaulted' }).click();
  await expect(loan.getByText('Defaulted', { exact: true })).toBeVisible();

  const writeOff = section(owner, 'Write off');
  await writeOff.getByLabel('Why it will not be repaid').fill('The borrower cannot be found');
  await writeOff.getByRole('button', { name: 'Review request' }).click();
  await writeOff.getByRole('button', { name: 'Ask to write off' }).click();
  await writeOff.getByRole('button', { name: 'Review write-off' }).click();
  await writeOff.getByRole('button', { name: 'Confirm write-off' }).click();
  await expect(loan.getByText('Written off', { exact: true })).toBeVisible();
  await expect(loan.getByRole('table', { name: 'Write-offs' })).toContainText('NGN 100,000.00');

  const writeOffUndo = section(owner, 'Reverse the write-off');
  await writeOffUndo.getByLabel('Why it must be reversed').fill('Found again');
  await writeOffUndo.getByRole('button', { name: 'Review request' }).click();
  await writeOffUndo.getByRole('button', { name: 'Ask to reverse' }).click();
  await writeOffUndo.getByRole('button', { name: 'Review reversal' }).click();
  await writeOffUndo.getByRole('button', { name: 'Confirm reversal' }).click();
  await expect(loan.getByText('Defaulted', { exact: true })).toBeVisible();

  const correction = section(owner, 'Correct the default');
  await correction.getByLabel('Why it was a mistake').fill('Payment was arranged');
  await correction.getByRole('button', { name: 'Review correction' }).click();
  await correction.getByRole('button', { name: 'Remove the default' }).click();
  await expect(loan.getByText('Money handed over', { exact: true })).toBeVisible();

  // It was a mistake. With nobody else who may reverse, the owner confirms alone and is told what is recorded.
  const reversal = section(owner, 'Reverse the disbursement');
  await reversal.getByLabel('Why it must be reversed').fill('The cash was never handed over');
  await reversal.getByRole('button', { name: 'Review request' }).click();
  await reversal.getByRole('button', { name: 'Ask to reverse' }).click();
  await expect(reversal).toContainText('the activity record says there was no second person');
  await reversal.getByRole('button', { name: 'Review reversal' }).click();
  await reversal.getByRole('button', { name: 'Confirm reversal' }).click();
  await expect(loan.locator('dd').getByText('Reversed', { exact: true })).toBeVisible();

  // Nobody approves their own: the owner submitted the application made at the start of this file.
  await owner.goto(`/loans/${loanApplicationId}`);
  await owner.getByLabel(/^Reason/).fill('My own');
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByRole('alert').filter({ hasText: 'Someone else must approve' })).toBeVisible();

  // The same for an investment: the clerk submits, is refused a decision, and the owner approves.
  await page.goto(`/customers/${borrower.customerId}`);
  const investments = section(page, 'Investments');
  await investments
    .getByLabel('Investment product')
    .selectOption({ label: 'Market plan (NGN 1,000.00 to NGN 500,000.00)' });
  await investments.getByLabel('Amount (NGN)').fill('100,000');
  await investments.getByRole('button', { name: 'Submit application' }).click();
  await expect(investments.getByRole('status')).toContainText('previewed return of NGN 10,000.00');
  await investments.getByRole('link', { name: 'Open' }).click();
  await expect(page.getByText('The return is a preview only.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const investedId = page.url().split('/').pop()!;
  expect(
    (await call(page, 'POST', `/v1/merchant/investment-applications/${investedId}/decision`, decision))
      .status,
  ).toBe(403);
  await owner.goto(`/investments/${investedId}`);
  await owner.getByLabel(/^Reason/).fill('Known saver');
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByText('Approved (no money taken in)')).toBeVisible();
  await owner.goto(`/investments/${investmentApplicationId}`);
  await owner.getByLabel(/^Reason/).fill('My own');
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByRole('alert').filter({ hasText: 'Someone else must approve' })).toBeVisible();

  // Opening balances are the owner's alone: the clerk is refused, the owner records one, once, and reverses it.
  const openingsPath = `/v1/merchant/customers/${borrower.customerId}/opening-balances`;
  expect((await call(page, 'GET', openingsPath)).status).toBe(403);
  await owner.goto(`/customers/${borrower.customerId}`);
  const openings = section(owner, 'Opening balances');
  // What the wallet holds is shown before anything is entered.
  await expect(openings.getByText('Savings now', { exact: true })).toBeVisible();
  const openOnce = async () => {
    await openings.getByLabel('Opening amount (NGN)').fill('2,500');
    await openings.getByLabel(/^Reason \(/).fill('Balance in the old passbook');
    await openings.getByRole('button', { name: 'Review opening balance' }).click();
    await openings.getByRole('button', { name: 'Record opening balance' }).click();
  };
  await openOnce();
  await expect(openings.getByRole('status')).toHaveText('Opening balance recorded.');
  expect((await savingsOf(borrower.customerId)).savings).toBe('250000');
  await openOnce();
  await expect(openings.getByRole('alert')).toContainText('already has an opening balance');
  await openings.getByRole('button', { name: 'Back' }).click();
  await openings.getByRole('button', { name: 'Reverse' }).click();
  await openings.getByLabel(/^Reason for reversing/).fill('Entered on the wrong customer');
  await openings.getByRole('button', { name: 'Confirm reversal' }).click();
  await expect(openings.getByText(/^Reversed .*Entered on the wrong customer$/)).toBeVisible();
  expect((await savingsOf(borrower.customerId)).savings).toBe('0');
  // A replacement says what it replaces before and after it is recorded.
  await openings.getByLabel('Opening amount (NGN)').fill('900');
  await openings.getByLabel(/^Reason \(/).fill('Counted again');
  await openings.getByRole('button', { name: 'Review opening balance' }).click();
  await expect(openings.getByText(/^This replaces the .*2,500.* cannot tell whether/)).toBeVisible();
  await openings.getByRole('button', { name: 'Record opening balance' }).click();
  await expect(openings.getByText(/^Replaces .*2,500.* and reversed /)).toBeVisible();
  await expect(openings.getByText(/^Replaced by .*900/)).toBeVisible();
  expect((await savingsOf(borrower.customerId)).savings).toBe('90000');

  // Another branch: the clerk, moved to a second branch, sees nothing of this customer's.
  const second = await call(owner, 'POST', '/v1/merchant/branches', { name: 'Loans second branch' });
  expect(second.status).toBe(201);
  const members = await listed<{ membershipId: string; email: string }>(owner, '/v1/merchant/members');
  const membershipId = members.find((member) => member.email === clerk.email)!.membershipId;
  const moved = await call(owner, 'POST', `/v1/merchant/members/${membershipId}/assignment`, {
    roleId,
    branchId: (second.body as { branchId: string }).branchId,
  });
  expect(moved.status).toBe(200);
  await page.goto(`/loans/${applicationId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await page.goto('/loans');
  await expect(page.getByText('No loan applications yet.')).toBeVisible();
  await page.goto(`/investments/${investedId}`);
  await expect(page.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await theirs.close();
});

test('every screen of the first release fits a phone', async () => {
  test.setTimeout(150_000);
  const desktop = owner.viewportSize()!;
  await owner.setViewportSize({ width: 360, height: 800 });
  const tooWide: string[] = [];

  const visit = async (path: string) => {
    await owner.goto(path);
    await expect(owner.getByRole('heading', { level: 1 }), path).toBeVisible();
    await expect(owner.getByRole('status').filter({ hasText: /^Loading/ }), path).toHaveCount(0);
    // A wide table scrolls inside its own box; the page itself must not scroll sideways.
    const width = await owner.evaluate(() => document.documentElement.scrollWidth);
    if (width > 360) {
      // Name what sticks out, so a failure says what to fix.
      const culprits = await owner.evaluate(() =>
        [...document.querySelectorAll('main *, header *')]
          .filter((el) => !el.closest('.table') && el.getBoundingClientRect().right > 360)
          .slice(0, 5)
          .map((el) => `${el.tagName} ${(el.textContent ?? '').slice(0, 40)}`),
      );
      tooWide.push(`${path}: ${width}px ${culprits.join(' | ')}`);
    }
  };

  for (const path of [
    '/dashboard',
    '/notifications',
    '/audit',
    '/customers',
    '/customers/new',
    `/customers/${saver.customerId}`,
    '/collections',
    '/remittances',
    '/branches',
    `/branches/${ids.branchId}`,
    '/staff',
    '/setup',
    '/subscription',
    '/settings',
    '/support',
    '/ledger',
    '/ledger/reports',
    '/ledger/entries/new',
    '/login/enrol',
  ])
    await visit(path);

  // The agent and role pages, reached as a person reaches them: from their lists.
  for (const list of ['agents', 'roles']) {
    await visit(`/${list}`);
    const first = owner.getByRole('main').locator(`a[href^="/${list}/"]`).first();
    await visit((await first.getAttribute('href'))!);
  }

  expect(tooWide).toEqual([]);
  await owner.setViewportSize(desktop);
});

test('after a session has ended nothing is shown and nothing is done', async ({ browser }) => {
  test.setTimeout(90_000);
  const [waiting] = (await collectionsOf(saver.customerId)).filter((item) => item.status === 'recorded');
  const theirs = await browser.newContext();
  const page = await theirs.newPage();
  await signIn(page, seeded.owner, seeded.business);
  const count = (await remittances()).length;

  // Only the access token has run out while the confirmation was open: nothing is repeated behind the person's back.
  await review(page, '500');
  await theirs.clearCookies({ name: '__Secure-ak_at' });
  await confirm(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing was saved' })).toBeVisible();
  expect(await remittances()).toHaveLength(count);

  // The whole session is gone while the confirmation is open.
  await page.getByRole('button', { name: 'Review approval' }).click();
  await expect(confirm(page)).toBeEnabled();
  await theirs.clearCookies();
  await confirm(page).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await remittances()).toHaveLength(count);
  expect(await statusOf(waiting!.collectionId)).toBe('recorded');

  // And no screen of the journey opens, by its address.
  const screens = [
    '/dashboard',
    '/customers',
    '/customers/new',
    `/customers/${saver.customerId}`,
    '/collections',
    '/remittances',
  ];
  for (const path of screens) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login$/);
    await expect(page.getByText(saver.name)).toHaveCount(0);
  }

  // Signing in again takes up where the server is.
  await signIn(page, seeded.owner, seeded.business);
  await theirs.close();
});

test('an agent records a collection on their page, once, and a reload ends the session', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const theirs = await browser.newContext();
  const page = await theirs.newPage();
  let sent = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/v1/agent/collections')) sent += 1;
  });

  await page.goto('/agent');
  await page.getByLabel('Email').fill(seeded.agent.email);
  await page.getByLabel('Password').fill('not the password at all');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'not right' })).toBeVisible();
  await page.getByLabel('Password').fill(seeded.agent.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(seeded.business)).toBeVisible();

  const before = (await collectionsOf(saver.customerId)).length;
  await page.getByLabel('Find a customer').fill(saver.name);
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('radio', { name: new RegExp(saver.name) }).check();
  // The tests share one business and saver, so this amount is one that no other test records.
  await page.getByLabel(/Cash collected/).fill('650');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('group', { name: 'Confirm the entry' })).toContainText('NGN 650.00');
  expect(await collectionsOf(saver.customerId)).toHaveLength(before);
  await page.getByRole('button', { name: 'Confirm and record' }).dblclick();
  await expect(page.getByRole('status').filter({ hasText: 'Recorded NGN 650.00' })).toBeVisible();
  expect(sent).toBe(1);
  expect(await collectionsOf(saver.customerId)).toHaveLength(before + 1);
  const recorded = section(page, 'Your collections').getByRole('row').filter({ hasText: 'NGN 650.00' });
  await expect(recorded).toHaveCount(1);
  await expect(recorded).toContainText('Awaiting approval');

  // The token is in the page's memory only.
  expect(await theirs.cookies()).toEqual([]);
  expect(await page.evaluate(() => window.localStorage.length + window.sessionStorage.length)).toBe(0);

  // The manager sees it where they approve.
  await owner.goto('/remittances');
  const selected = owner.getByRole('checkbox', { name: /NGN 650\.00/ });
  await expect(selected).toHaveCount(1);
  const beforeApproval = (await remittances()).length;
  const balanceBefore = await savingsOf(saver.customerId);
  const target = /\/v1\/merchant\/remittances(?:\?.*)?$/;
  const approvalBodies: unknown[] = [];
  await owner.route(target, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    approvalBodies.push(route.request().postDataJSON());
    if (approvalBodies.length === 1) return route.abort();
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort();
  });
  try {
    await selected.check();
    await owner.getByLabel(/Cash counted/).fill('650');
    await owner.getByRole('button', { name: 'Review approval' }).click();
    await confirm(owner).click();
    await expect(owner.getByRole('alert').filter({ hasText: 'approval outcome is unknown' })).toBeVisible();
    await expect(confirm(owner)).toHaveCount(0);
    await expect(owner.getByRole('button', { name: 'Review approval' })).toHaveCount(0);

    const approval = section(owner, 'Approve a hand-in');
    const retry = approval.getByRole('button', { name: 'Resubmit the same hand-in' });
    const check = approval.getByRole('button', { name: 'Check submitted hand-in' });
    await expect(retry).toHaveCount(0);
    expect(await remittances()).toHaveLength(beforeApproval);
    expect(await savingsOf(saver.customerId)).toEqual(balanceBefore);
    await check.click();
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(check).toBeEnabled();
    await expect(retry).toHaveCount(0);
    const submitted = (approvalBodies[0] as { collectionIds: string[] }).collectionIds;
    await expect(approval).toContainText(submitted[0]!);
    await check.click();
    const evidence = section(owner, 'Hand-in reconciliation');
    await expect(
      evidence.getByRole('status').filter({ hasText: 'The linked collections match the approved count.' }),
    ).toBeVisible();
    const reference = await evidence.getByRole('rowheader').innerText();
    expect([reference]).toEqual(submitted);
    expect(approvalBodies).toEqual([approvalBodies[0], approvalBodies[0]]);
    expect(await remittances()).toHaveLength(beforeApproval + 1);
    const after = await savingsOf(saver.customerId);
    expect(BigInt(after.savings) - BigInt(balanceBefore.savings)).toBe(64_350n);
    expect(BigInt(balanceBefore.awaiting) - BigInt(after.awaiting)).toBe(65_000n);
  } finally {
    await owner.unroute(target);
  }

  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(section(page, 'Record a collection')).toHaveCount(0);
  await theirs.close();
});
