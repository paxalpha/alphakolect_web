import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { call, enterSignIn, section, setUpFactor, signIn, type SignInAs } from '../e2e/support/browser';
import { endTrial } from '../e2e/support/clock';
import { agentSession } from '../e2e/support/demo';
import { API, mailedToken } from '../e2e/support/synthetic';
import { capture, note, save, step, watch } from './capture';
import { closedMonth } from './closed-month';
import { invoices } from './invoices';
import { BRANCHES, BUSINESS, customerName, phone } from './people';
import { lostConnection } from './lost-connection';
import { support } from './support';
import { cashier } from './cashier';
import { addCustomer } from './add-customer';
import { secondFactor } from './second-factor';

// One business on an ordinary day, then every screen as each kind of person. Everything here is invented.

type Json = Record<string, any>;

const CUSTOMERS = 320;
const id = randomBytes(4).toString('hex');
const email = (who: string) => `${who}-${id}@example.test`;
const password = () => `synthetic ${randomBytes(12).toString('hex')}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

/** A request from the signed-in page; anything but success stops the walk, naming what was refused. */
async function api(page: Page, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) {
  const res = await call(page, method, path, body, { idempotencyKey: randomUUID() });
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
/** The same, where a refusal is only worth noting. */
async function attempt(page: Page, method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown) {
  try {
    return await api(page, method, path, body);
  } catch (error) {
    note('seed-refused.txt', String(error).slice(0, 300));
    return undefined;
  }
}
async function all(page: Page, path: string) {
  const items: Json[] = [];
  let cursor: string | null = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const res: Json = await api(page, 'GET', `${path}${sep}limit=100${cursor ? `&cursor=${cursor}` : ''}`);
    items.push(...res.items);
    cursor = res.nextCursor;
  } while (cursor);
  return items;
}

async function person(browser: Browser, who: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  watch(page, who);
  return { context, page };
}

test('walk the web app as each kind of person', async ({ browser, request, playwright }) => {
  const owner: SignInAs = { email: email('owner'), password: password(), owner: true };
  const own = await person(browser, 'owner');
  const o = own.page;

  // Signed out: what a stranger meets first.
  for (const [name, path] of [
    ['00-home', '/'],
    ['00-signup', '/signup'],
    ['00-login', '/login'],
    ['00-forgot', '/forgot-password'],
    ['00-agent-signin', '/agent'],
    ['00-platform-login', '/platform/login'],
    ['00-unknown-page', '/nothing-here'],
  ] as const)
    await step(o, name, () => o.goto(path));
  await step(o, '00-wrong-password', async () => {
    await enterSignIn(o, { email: owner.email, password: 'not the password' });
    await o.waitForTimeout(1000);
  });

  // The business and its owner.
  expect(
    (
      await request.post(`${API}/v1/auth/signup`, {
        data: { email: owner.email, password: owner.password, businessName: BUSINESS.slice(0, 120) },
      })
    ).status(),
  ).toBe(202);
  const verify = await mailedToken(request, owner.email, 'verify-email');
  expect((await request.post(`${API}/v1/auth/email/verify`, { data: { token: verify } })).status()).toBe(204);
  await signIn(o, owner, BUSINESS.slice(0, 120));
  await step(o, '01-owner-first-dashboard', () => o.goto('/dashboard'));
  await step(o, '01-owner-empty-customers', () => o.goto('/customers'));
  await step(o, '01-owner-empty-remittances', () => o.goto('/remittances'));
  await step(o, '01-owner-empty-setup', () => o.goto('/setup'));

  // Branches, packages, roles, people.
  const branchIds: string[] = [];
  for (const name of BRANCHES)
    branchIds.push((await api(o, 'POST', '/v1/merchant/branches', { name })).branchId);
  const flexible = (
    await api(o, 'POST', '/v1/merchant/packages', {
      name: 'Daily market savings (any amount from ₦500)',
      kind: 'flexible',
      amountMinor: '50000',
      feeRule: 'percentage',
      feeRateBp: 100,
    })
  ).packageId;
  await api(o, 'POST', '/v1/merchant/packages', {
    name: 'Weekly fixed contribution ₦5,000',
    kind: 'fixed',
    amountMinor: '500000',
    feeRule: 'first_contribution',
  });
  const role = async (name: string, permissions: string[]) => {
    const roleId = (await api(o, 'POST', '/v1/merchant/roles', { name })).roleId;
    await api(o, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions });
    return roleId as string;
  };
  const tellerRole = await role('Branch teller', [
    'merchant.customers.read',
    'merchant.customers.manage',
    'merchant.savings.read',
    'merchant.withdrawals.create',
    'merchant.support.read',
  ]);
  const approverRole = await role('Supervisor who approves hand-ins and applications', [
    'merchant.branches.read',
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.remittances.approve',
    'merchant.ledger.read',
    'merchant.members.read',
    'merchant.loans.read',
    'merchant.loans.approve',
    'merchant.investments.read',
    'merchant.investments.approve',
  ]);
  const invite = async (who: string, data: Json) => {
    const invited = { email: email(who), password: password() };
    await api(o, 'POST', '/v1/merchant/invitations', { email: invited.email, ...data });
    const token = await mailedToken(request, invited.email, 'set-password');
    const set = await request.post(`${API}/v1/auth/password/setup`, {
      data: { token, password: invited.password },
    });
    expect(set.status(), who).toBe(204);
    return invited;
  };
  const teller = await invite('teller', { kind: 'staff', roleId: tellerRole, branchId: branchIds[1] });
  const approver = await invite('approver', { kind: 'staff', roleId: approverRole });
  const agents = [
    await invite('agent-oluwaseyifunmi.adebayo-ogunleye.mile12', { kind: 'agent' }),
    await invite('agent-chukwuemeka', { kind: 'agent' }),
    await invite('agent-hauwa', { kind: 'agent' }),
  ];
  await api(o, 'POST', '/v1/merchant/invitations', { email: email('never-answered'), kind: 'agent' });
  const members = await all(o, '/v1/merchant/members');
  const membershipOf = (e: string) => members.find((m) => m.email === e)!.membershipId as string;
  const agentIds = agents.map((a) => membershipOf(a.email));

  // Customers, their enrolments and the balances they brought with them.
  const customers: { id: string; agent: number; branch: number }[] = [];
  for (let i = 0; i < CUSTOMERS; i += 1) {
    const agent = i % 3;
    const branch = i % 4;
    const created = await api(o, 'POST', '/v1/merchant/customers', {
      branchId: branchIds[branch],
      agentMembershipId: agentIds[agent],
      fullName: customerName(i),
      phone: phone(i),
      ...(i % 9 === 0 ? { address: 'Shop 14B, Row K, behind the second gate, Mile 12 Market, Lagos' } : {}),
    });
    customers.push({ id: created.customerId, agent, branch });
    if (i < 220)
      await api(o, 'PUT', `/v1/merchant/customers/${created.customerId}/enrolment`, { packageId: flexible });
  }
  const openings: Json[] = [];
  for (let i = 0; i < 150; i += 1) {
    const amountMinor =
      i === 5 ? '987654321050' : i === 0 ? '12500000000' : String(200_000 + ((i * 7919) % 900) * 5_000);
    openings.push(
      await api(o, 'POST', `/v1/merchant/customers/${customers[i]!.id}/opening-balances`, {
        wallet: 'savings',
        amountMinor,
        reason: 'Balance from the old passbook',
      }),
    );
  }

  await addCustomer(o);

  // Cash in the books, a mistake in them, and its reversal.
  const chart = (await api(o, 'GET', '/v1/merchant/ledger/accounts')).items as Json[];
  const account = (code: string) => chart.find((a) => a.code === code)!.accountId as string;
  const capital = chart.find((a) => a.type === 'equity')!.accountId as string;
  const entry = async (narrative: string, debit: string, credit: string, amountMinor: string) =>
    (
      await api(o, 'POST', '/v1/merchant/ledger/entries', {
        effectiveDate: today(),
        narrative,
        lines: [
          { accountId: debit, side: 'debit', amountMinor },
          { accountId: credit, side: 'credit', amountMinor },
        ],
      })
    ).entryId as string;
  await entry('Capital paid into the office safe', account('1200'), capital, '5000000000');
  const mistake = await entry('Capital keyed twice by mistake', account('1200'), capital, '75000000');
  await api(o, 'POST', `/v1/merchant/ledger/entries/${mistake}/reversal`, {
    narrative: 'Keyed twice; reversing the second',
  });

  // The platform: an administrator, a price, the business's first invoice and a notice to it.
  const platform = await person(browser, 'platform');
  const p = platform.page;
  const admin = { email: 'platform-e2e@example.test', password: password() };
  const adminToken = await mailedToken(request, admin.email, 'set-password');
  await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: adminToken, password: admin.password },
  });
  await p.goto('/platform/login');
  await p.getByLabel('Email').fill(admin.email);
  await p.getByLabel('Password').fill(admin.password);
  await p.getByRole('button', { name: 'Sign in', exact: true }).click();
  await setUpFactor(p);
  await expect(p).toHaveURL(/\/platform$/);
  const merchantId = (await api(o, 'GET', '/v1/merchant/profile')).merchantId as string;
  await attempt(p, 'POST', '/v1/platform/billing/plans', {
    minAgents: 1,
    maxAgents: 10,
    priceMinor: '1500000',
    // A new price starts at least thirty days out, counted in Lagos.
    effectiveFrom: new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(
      new Date(Date.now() + 31 * 86_400_000),
    ),
  });
  endTrial(owner.email);
  await attempt(p, 'POST', '/v1/platform/billing/subscriptions', { merchantId });
  await attempt(p, 'POST', '/v1/platform/billing/invoices/issue', {});
  await attempt(p, 'POST', '/v1/platform/support/announcements', {
    title: 'Planned maintenance on Sunday night between 11 pm and 1 am',
    body: 'Collections recorded before 11 pm are safe. Please ask agents to hand in cash before then.',
  });
  const ticket = await attempt(o, 'POST', '/v1/merchant/support/tickets', {
    category: 'account',
    subject: 'A customer was charged the collection fee twice and is asking us for the money back',
    message: 'Please look at yesterday’s hand-in. The customer says the fee left their balance two times.',
  });
  if (ticket)
    await attempt(p, 'POST', `/v1/platform/support/tickets/${ticket.id}/messages`, {
      message: 'We are looking at it. Please send the collection date and the customer’s phone number.',
    });

  await support(o, p);

  // The day's collections.
  const sessions = [];
  for (const a of agents) sessions.push(await agentSession(await playwright.request.newContext(), a));
  const collected: { id: string; amount: bigint; customer: number }[][] = [[], [], []];
  for (let agent = 0; agent < 3; agent += 1) {
    const theirs = customers.map((c, i) => ({ ...c, i })).filter((c) => c.agent === agent && c.i < 220);
    for (const [n, c] of theirs.slice(0, 24).entries()) {
      const amount = n === 3 ? '250000000' : String(50_000 + ((n * 13) % 9) * 25_000);
      const res = await sessions[agent]!.collect(c.id, amount, randomUUID());
      if (res.collectionId)
        collected[agent]!.push({ id: res.collectionId, amount: BigInt(amount), customer: c.i });
      else note('seed-refused.txt', `collect ${agent}/${n}: ${res.status} ${res.code}`);
    }
  }
  const total = (items: { amount: bigint }[]) => items.reduce((sum, x) => sum + x.amount, 0n);
  const naira = (minor: bigint) => `${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`;

  // Loan and investment applications, decided by the supervisor.
  const loanProduct = await api(o, 'POST', '/v1/merchant/loan-products', {
    name: 'Market trader working capital (12 weeks)',
    interestRateBp: 1250,
    frequency: 'weekly',
    installments: 12,
    chargeMinor: '250000',
    minPrincipalMinor: '1000000',
    maxPrincipalMinor: '10000000000',
  });
  const loanIds: string[] = [];
  for (let i = 0; i < 9; i += 1) {
    const made = await attempt(o, 'POST', `/v1/merchant/customers/${customers[i]!.id}/loan-applications`, {
      productId: loanProduct.productId,
      principalMinor: String(5_000_000 + i * 12_345_600),
      purpose: 'Stock for the festive season: rice, palm oil and tinned tomatoes for the stall',
    });
    if (made) loanIds.push(made.applicationId);
  }
  const plan = await api(o, 'POST', '/v1/merchant/investment-products', {
    name: 'Ninety-day fixed investment',
    rateBp: 900,
    termDays: 90,
    minPrincipalMinor: '1000000',
    maxPrincipalMinor: '10000000000',
  });
  const investmentIds: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const made = await attempt(
      o,
      'POST',
      `/v1/merchant/customers/${customers[i]!.id}/investment-applications`,
      {
        productId: plan.productId,
        principalMinor: String(10_000_000 * (i + 1)),
      },
    );
    if (made) investmentIds.push(made.applicationId);
  }

  // The field agent, on the phone they would hold.
  const field = await person(browser, 'agent');
  const g = field.page;
  await step(g, '20-agent-desk', async () => {
    await g.goto('/agent');
    await g.getByLabel('Email').fill(agents[0]!.email);
    await g.getByLabel('Password').fill(agents[0]!.password);
    await g.getByRole('button', { name: 'Sign in' }).click();
    await expect(g.getByRole('heading', { name: 'Record a collection' })).toBeVisible();
  });
  await step(g, '21-agent-find', async () => {
    await g.getByLabel('Find a customer').fill('Alhaja');
    await g.getByRole('button', { name: 'Find' }).click();
    await expect(g.getByRole('radio').first()).toBeVisible();
  });
  await step(g, '22-agent-nobody-found', async () => {
    await g.getByLabel('Find a customer').fill('zzzz');
    await g.getByRole('button', { name: 'Find' }).click();
    await g.waitForTimeout(800);
  });
  await step(g, '23-agent-too-small', async () => {
    await g.getByLabel('Find a customer').fill('');
    await g.getByRole('button', { name: 'Find' }).click();
    await g.getByRole('radio').first().check();
    await g.getByLabel('Cash collected (NGN)').fill('10');
    await g.getByRole('button', { name: 'Review' }).click();
    await g.getByRole('button', { name: 'Confirm and record' }).click();
    await g.waitForTimeout(1000);
  });
  await step(g, '24-agent-review', async () => {
    await g.getByLabel('Cash collected (NGN)').fill('2,500');
    await g.getByRole('button', { name: 'Review' }).click();
  });
  await step(g, '25-agent-recorded', async () => {
    await g.getByRole('button', { name: 'Confirm and record' }).click();
    await g.waitForTimeout(1500);
  });

  // The supervisor.
  const sup = await person(browser, 'approver');
  const s = sup.page;
  const approverSignIn: SignInAs = { ...approver, owner: true };
  await step(s, '2a-first-sign-in-second-factor', async () => {
    await enterSignIn(s, approverSignIn);
    await expect(s).toHaveURL(/\/login\/enrol$/);
  });
  approverSignIn.factor = await setUpFactor(s);
  await secondFactor(browser, owner, BUSINESS.slice(0, 120));
  await step(s, '30-approver-dashboard', () => s.goto('/dashboard'));
  await step(s, '31-approver-hand-in', () => s.goto('/remittances'));
  const boxes = s.getByRole('checkbox');
  await step(s, '32-approver-wrong-cash', async () => {
    await s.getByLabel('Agent').selectOption(agentIds[0]!);
    // The list is paged across all agents: note what shows first, then load the rest as a person would have to.
    note('day.txt', `hand-in screen, agent A, first page: ${await boxes.count()} boxes`);
    const more = s.locator('form').getByRole('button', { name: 'Show more' });
    for (let page = 0; page < 20 && (await more.isVisible()); page += 1) {
      await more.click();
      await s.waitForTimeout(500);
    }
    for (let i = 0; i < (await boxes.count()); i += 1) await boxes.nth(i).check();
    await s.getByLabel(/Cash counted/).fill('1000');
    await s.getByRole('button', { name: 'Review approval' }).click();
    await s.getByRole('button', { name: 'Confirm and approve' }).click();
    await expect(s.getByRole('alert').first()).toBeVisible();
  });
  await step(s, '33-approver-approved', async () => {
    const waiting = await all(s, '/v1/merchant/collections?status=recorded');
    const mine = waiting.filter((c) => c.agentMembershipId === agentIds[0]);
    const cash = total(mine.map((c) => ({ amount: BigInt(c.amount.amountMinor) })));
    note('day.txt', `agent A: ${mine.length} waiting, NGN ${naira(cash)}, boxes ${await boxes.count()}`);
    await s.getByLabel(/Cash counted/).fill(naira(cash));
    await s.getByRole('button', { name: 'Review approval' }).click();
    await s.getByRole('button', { name: 'Confirm and approve' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
  });
  await step(s, '34-approver-reconciliation', async () => {
    await s.getByRole('button', { name: 'Review approved hand-in' }).click();
    await expect(section(s, 'Hand-in reconciliation')).toBeVisible();
  });
  for (const [n, applicationId] of loanIds.slice(0, 5).entries())
    await attempt(s, 'POST', `/v1/merchant/loan-applications/${applicationId}/decision`, {
      decision: n === 4 ? 'rejected' : 'approved',
      reason: n === 4 ? 'Already owes a neighbouring society' : 'Saves daily without a gap',
    });
  if (investmentIds[0])
    await attempt(s, 'POST', `/v1/merchant/investment-applications/${investmentIds[0]}/decision`, {
      decision: 'approved',
      reason: 'Money received',
    });
  await step(s, '35-approver-loans', () => s.goto('/loans'));
  await step(s, '36-approver-loan-waiting', () => s.goto(`/loans/${loanIds[6]}`));
  await step(s, '37-approver-customers', () => s.goto('/customers'));
  await step(s, '38-approver-not-allowed-settings', () => s.goto('/settings'));

  // The rest of the day: another hand-in, two cancellations, withdrawals, moves and a corrected opening balance.
  const second = collected[1]!.slice(0, 18);
  await api(o, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: agentIds[1],
    collectionIds: second.map((c) => c.id),
    cashMinor: String(total(second)),
  });
  for (const c of collected[2]!.slice(0, 2))
    await api(o, 'POST', `/v1/merchant/collections/${c.id}/cancellation`, {
      reason: 'Customer says the money was never handed over',
    });
  await lostConnection(s, agentIds[2]!);
  for (let i = 6; i < 16; i += 1)
    await attempt(o, 'POST', `/v1/merchant/customers/${customers[i]!.id}/withdrawals`, {
      wallet: 'savings',
      amountMinor: '150000',
    });
  for (let i = 6; i < 9; i += 1)
    await attempt(o, 'POST', `/v1/merchant/customers/${customers[i]!.id}/target-transfers`, {
      amountMinor: '100000',
    });
  await attempt(o, 'POST', `/v1/merchant/customers/${customers[6]!.id}/withdrawals`, {
    wallet: 'target',
    amountMinor: '40000',
  });
  await api(o, 'POST', `/v1/merchant/opening-balances/${openings[9]!.openingBalanceId}/reversal`, {
    reason: 'Copied from the wrong passbook',
  });
  for (const i of [300, 301])
    await attempt(o, 'POST', `/v1/merchant/customers/${customers[i]!.id}/deactivate`, {});

  // The figures as the server gives them, to set beside what the screens say.
  const day = today();
  const accounts = (await api(o, 'GET', '/v1/merchant/ledger/accounts')).items as Json[];
  let savings = 0n;
  let target = 0n;
  let awaiting = 0n;
  for (const c of customers) {
    const v = await api(o, 'GET', `/v1/merchant/customers/${c.id}/savings`);
    savings += BigInt(v.savings.amountMinor);
    target += BigInt(v.targetSavings.amountMinor);
    awaiting += BigInt(v.awaitingConfirmation.amountMinor);
  }
  const collections = await all(o, '/v1/merchant/collections');
  const byStatus: Record<string, { count: number; minor: bigint; fee: bigint }> = {};
  for (const c of collections) {
    const row = (byStatus[c.status] ??= { count: 0, minor: 0n, fee: 0n });
    row.count += 1;
    row.minor += BigInt(c.amount.amountMinor);
    row.fee += BigInt(c.fee?.amountMinor ?? 0);
  }
  const statements: Json = {};
  for (const code of ['1200', '2100', '2110']) {
    const acc = accounts.find((a) => a.code === code && !a.subject)!;
    const st = await api(
      o,
      'GET',
      `/v1/merchant/ledger/accounts/${acc.accountId}/statement?from=${day}&to=${day}&limit=1`,
    );
    statements[code] = { balance: acc.balance, opening: st.openingBalance, closing: st.closingBalance };
  }
  save(
    'figures.json',
    JSON.stringify(
      {
        sumOfCustomers: { savings, target, awaiting },
        collections: byStatus,
        remittances: (await all(o, '/v1/merchant/remittances')).map((r) => ({
          cash: r.cash.amountMinor,
          fees: r.feeTotal.amountMinor,
          count: r.collectionCount,
        })),
        statements,
        trialBalance: await api(o, 'GET', `/v1/merchant/reports/trial-balance?asOf=${day}`),
        balanceSheet: await api(o, 'GET', `/v1/merchant/reports/balance-sheet?asOf=${day}`),
        profitAndLoss: await api(o, 'GET', `/v1/merchant/reports/profit-and-loss?from=2020-01-01&to=${day}`),
      },
      (_, v) => (typeof v === 'bigint' ? String(v) : v),
      1,
    ),
  );

  // The owner, on every screen.
  const big = customers[5]!.id;
  const busy = customers[6]!.id;
  const agentCustomer = customers[0]!.id;
  for (const [name, path] of [
    ['40-owner-dashboard', '/dashboard'],
    ['41-owner-notifications', '/notifications'],
    ['42-owner-customers', '/customers'],
    ['43-owner-new-customer', '/customers/new'],
    ['44-owner-customer-long-and-rich', `/customers/${big}`],
    ['45-owner-customer-busy-day', `/customers/${busy}`],
    ['46-owner-customer-collections', `/customers/${agentCustomer}`],
    ['47-owner-customer-opening-reversed', `/customers/${customers[9]!.id}`],
    ['48-owner-customer-deactivated', `/customers/${customers[300]!.id}`],
    ['49-owner-collections', '/collections'],
    ['50-owner-remittances', '/remittances'],
    ['51-owner-loans', '/loans'],
    ['52-owner-loan-approved', `/loans/${loanIds[0]}`],
    ['53-owner-investments', '/investments'],
    ['54-owner-investment', `/investments/${investmentIds[1]}`],
    ['55-owner-ledger', '/ledger'],
    ['56-owner-entry-reversed', `/ledger/entries/${mistake}`],
    ['57-owner-new-entry', '/ledger/entries/new'],
    ['58-owner-branches', '/branches'],
    ['59-owner-branch', `/branches/${branchIds[0]}`],
    ['60-owner-staff', '/staff'],
    ['61-owner-agents', '/agents'],
    ['62-owner-agent', `/agents/${agentIds[0]}`],
    ['63-owner-roles', '/roles'],
    ['64-owner-role', `/roles/${tellerRole}`],
    ['65-owner-setup', '/setup'],
    ['66-owner-support', '/support'],
    ['67-owner-ticket', `/support/${ticket?.id}`],
    ['68-owner-subscription', '/subscription'],
    ['69-owner-settings', '/settings'],
    ['70-owner-audit', '/audit'],
    ['71-owner-second-factor', '/login/enrol'],
  ] as const)
    await step(o, name, () => o.goto(path));

  await step(o, '72-owner-customer-search', async () => {
    await o.goto('/customers');
    await o
      .getByRole('searchbox')
      .or(o.getByLabel(/search|find/i))
      .first()
      .fill('Adébáyọ̀');
    await o.keyboard.press('Enter');
    await o.waitForTimeout(1000);
  });
  for (const code of ['1200', '2100']) {
    const acc = accounts.find((a) => a.code === code && !a.subject)!;
    await step(o, `73-owner-statement-${code}`, async () => {
      await o.goto(`/ledger/accounts/${acc.accountId}`);
      await o.getByLabel('From', { exact: true }).fill(day);
      await o.getByLabel('To', { exact: true }).fill(day);
      await o.getByRole('button', { name: 'View statement' }).click();
      await expect(section(o, 'Statement results')).toBeVisible();
    });
  }
  for (const report of ['trial-balance', 'balance-sheet', 'profit-and-loss']) {
    await step(o, `74-owner-report-${report}`, async () => {
      await o.goto('/ledger/reports');
      await o.getByRole('combobox', { name: 'Report', exact: true }).selectOption(report);
      if (report === 'profit-and-loss') {
        await o.getByLabel('From', { exact: true }).fill('2026-01-01');
        await o.getByLabel('To', { exact: true }).fill(day);
      } else await o.getByLabel('As of').fill(day);
      await o.getByRole('button', { name: 'View report' }).click();
      await o.waitForTimeout(1200);
    });
  }

  // Getting something wrong, and getting back.
  await step(o, '80-error-duplicate-phone', async () => {
    await o.goto('/customers/new');
    await o.getByLabel('Full name').fill('Someone Already Here');
    await o.getByLabel('Phone').fill(phone(0));
    await o.getByRole('button', { name: 'Save customer' }).click();
    await o.waitForTimeout(1200);
  });
  await step(o, '81-error-local-phone', async () => {
    await o.goto('/customers/new');
    await o.getByLabel('Full name').fill('Phone Typed The Usual Way');
    await o.getByLabel('Phone').fill('08031234567');
    await o.getByRole('button', { name: 'Save customer' }).click();
    await o.waitForTimeout(1200);
  });
  await step(o, '82-error-overdraw', async () => {
    await o.goto(`/customers/${busy}`);
    const moves = section(o, 'Withdrawals and moves');
    await moves.getByLabel('Movement amount (NGN)').fill('99,999,999');
    await moves.getByRole('button', { name: 'Review movement' }).click();
    await moves.getByRole('button', { name: /^Confirm/ }).click();
    await o.waitForTimeout(1200);
  });
  await step(o, '83-error-no-such-customer', () => o.goto('/customers/00000000-0000-4000-8000-000000000000'));
  await step(o, '84-error-not-an-id', () => o.goto('/customers/abc'));
  await step(o, '85-error-server-down', async () => {
    await o.route('**/v1/merchant/customers**', (route) => route.abort('failed'));
    await o.goto('/customers');
    await o.waitForTimeout(6000);
  });
  await o.unroute('**/v1/merchant/customers**');

  // The teller of one branch.
  const till = await person(browser, 'teller');
  const t = till.page;
  // Recording withdrawals is a money permission, so the teller sets up a second factor at first sign-in.
  await signIn(t, { ...teller, owner: true }, BUSINESS.slice(0, 120));
  const elsewhere = customers[0]!.id;
  const here = customers[1]!.id;
  for (const [name, path] of [
    ['90-teller-dashboard', '/dashboard'],
    ['91-teller-customers', '/customers'],
    ['92-teller-customer', `/customers/${here}`],
    ['93-teller-other-branch', `/customers/${elsewhere}`],
    ['94-teller-collections', '/collections'],
    ['95-teller-remittances', '/remittances'],
    ['96-teller-ledger-by-address', '/ledger'],
    ['97-teller-staff-by-address', '/staff'],
  ] as const)
    await step(t, name, () => t.goto(path));
  await cashier(t, here, elsewhere);
  await step(t, '98-teller-signed-out-elsewhere', async () => {
    await till.context.clearCookies();
    await t.getByRole('link', { name: 'Customers', exact: true }).click();
    await t.waitForTimeout(2000);
  });

  // The platform administrator, on every screen.
  for (const [name, path] of [
    ['a0-platform-home', '/platform'],
    ['a1-platform-merchants', '/platform/merchants'],
    ['a2-platform-staff', '/platform/staff'],
    ['a3-platform-billing', '/platform/billing'],
    ['a4-platform-support', '/platform/support'],
    ['a5-platform-ticket', `/platform/support/${ticket?.id}`],
    ['a6-platform-content', '/platform/support/content'],
    ['a7-platform-jobs', '/platform/jobs'],
    ['a8-platform-notifications', '/platform/notifications'],
    ['a9-platform-audit', '/platform/audit'],
  ] as const)
    await step(p, name, () => p.goto(path));
  await step(p, 'b0-platform-business', async () => {
    await p.goto('/platform/merchants');
    await p.getByRole('row').filter({ hasText: 'Synthetic' }).getByRole('button').first().click();
    await expect(section(p, 'Business details')).toBeVisible();
  });
  await capture(o, 'z-owner-last');

  // Last, because they change what the business may do.
  await closedMonth(o);
  await invoices({
    owner: o,
    agent: g,
    admin: p,
    browser,
    request,
    ownerEmail: owner.email,
    business: BUSINESS.slice(0, 120),
  });
});
