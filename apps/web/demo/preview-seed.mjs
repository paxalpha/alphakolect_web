// The invented data of the private preview (.devcontainer): a platform administrator, a business with its owner, a
// cashier, two agents and a customer who can sign in, two branches, customers with collections approved and waiting,
// and ledger history. Everything is made through the API's public operations. Prints the accounts as one JSON line.
//   PLATFORM_EMAIL=<the bootstrapped administrator> PREVIEW_ORIGIN=<web address> node apps/web/demo/preview-seed.mjs
import { randomInt, randomUUID } from 'node:crypto';
import process from 'node:process';
import {
  call,
  firstSignIn,
  mailedToken,
  newOwnerSession,
  print,
  synthetic,
  syntheticPassword,
} from './api.mjs';

const id = synthetic();
const account = (name) => ({ email: `${name}-${id}@example.test`, password: syntheticPassword() });
const platform = { email: process.env.PLATFORM_EMAIL, password: syntheticPassword() };
const owner = account('owner');
const cashier = account('cashier');
const agents = [account('agent1'), account('agent2')];
const customer = account('customer');
const business = 'Adaeze Thrift (invented)';
const key = () => ({ 'Idempotency-Key': randomUUID() });
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

async function setPassword(person) {
  await call('POST', '/v1/auth/password/setup', {
    body: { token: await mailedToken(person.email, 'set-password'), password: person.password },
    expect: 204,
  });
}

// ── the platform administrator ──
await setPassword(platform);
const platformSession = await firstSignIn('platform', platform.email, platform.password);
platform.factor = platformSession.factor;

// ── the business and its owner ──
await call('POST', '/v1/auth/signup', { body: { ...owner, businessName: business }, expect: 202 });
await call('POST', '/v1/auth/email/verify', {
  body: { token: await mailedToken(owner.email, 'verify-email') },
  expect: 204,
});
const boss = await newOwnerSession(owner.email, owner.password);
owner.factor = boss.factor;

const ikeja = await boss.post('/v1/merchant/branches', { name: 'Ikeja' });
const yaba = await boss.post('/v1/merchant/branches', { name: 'Yaba' });

const role = await boss.post('/v1/merchant/roles', { name: 'Cashier' });
await boss.put(`/v1/merchant/roles/${role.roleId}/permissions`, {
  permissions: [
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.withdrawals.create',
    'merchant.remittances.approve',
    'merchant.ledger.read',
  ],
});
await boss.post('/v1/merchant/invitations', { email: cashier.email, kind: 'staff', roleId: role.roleId });
await setPassword(cashier);

for (const agent of agents) {
  await boss.post('/v1/merchant/invitations', { email: agent.email, kind: 'agent' });
  await setPassword(agent);
  const { answer } = await call('POST', '/v1/auth/agent/login', {
    body: { email: agent.email, password: agent.password },
    expect: 200,
  });
  agent.membershipId = answer.session.membershipId;
  agent.bearer = { Authorization: `Bearer ${answer.accessToken}` };
}

// ── packages and customers ──
const daily = await boss.post('/v1/merchant/packages', {
  name: 'Daily NGN 500',
  kind: 'fixed',
  amountMinor: '50000',
  feeRule: 'first_contribution',
});
const flexible = await boss.post('/v1/merchant/packages', {
  name: 'Save any amount',
  kind: 'flexible',
  amountMinor: '100000',
  feeRule: 'percentage',
  feeRateBp: 100,
});

const names = [
  'Ngozi Okafor',
  'Emeka Balogun',
  'Funmi Adeyemi',
  'Tunde Bello',
  'Chiamaka Eze',
  'Ibrahim Musa',
  'Kemi Ojo',
  'Segun Ade',
];
const customers = [];
for (const [index, fullName] of names.entries()) {
  const agent = agents[index % 2];
  const added = await boss.post('/v1/merchant/customers', {
    branchId: index % 2 === 0 ? ikeja.branchId : yaba.branchId,
    agentMembershipId: agent.membershipId,
    fullName,
    phone: `081${String(randomInt(100_000_000)).padStart(8, '0')}`,
    ...(index === 0 ? { email: customer.email } : {}),
  });
  const onDaily = index % 2 === 0;
  await boss.put(`/v1/merchant/customers/${added.customerId}/enrolment`, {
    packageId: onDaily ? daily.packageId : flexible.packageId,
  });
  customers.push({ id: added.customerId, agent, onDaily });
}

// Money each customer had before the business started using AlphaKolect.
for (const [index, each] of customers.slice(0, 4).entries()) {
  await boss.post(
    `/v1/merchant/customers/${each.id}/opening-balances`,
    { wallet: 'savings', amountMinor: String((index + 2) * 1_000_000), reason: 'Balance from the old book' },
    201,
    key(),
  );
}

// ── collections: two rounds approved, one still waiting ──
async function collect(each) {
  const { answer } = await call('POST', '/v1/agent/collections', {
    body: { customerId: each.id, amountMinor: each.onDaily ? '100000' : '250000' },
    headers: { ...each.agent.bearer, ...key() },
    expect: 201,
  });
  return answer;
}
for (let round = 0; round < 2; round += 1) {
  for (const agent of agents) {
    const taken = [];
    for (const each of customers.filter((c) => c.agent === agent)) taken.push(await collect(each));
    await boss.post('/v1/merchant/remittances', {
      agentMembershipId: agent.membershipId,
      collectionIds: taken.map((t) => t.collectionId),
      cashMinor: String(taken.reduce((sum, t) => sum + Number(t.amount.amountMinor), 0)),
    });
  }
}
for (const each of customers) await collect(each);

// ── withdrawals and target savings ──
await boss.post(
  `/v1/merchant/customers/${customers[0].id}/withdrawals`,
  { wallet: 'savings', amountMinor: '500000' },
  201,
  key(),
);
await boss.post(
  `/v1/merchant/customers/${customers[1].id}/target-transfers`,
  { amountMinor: '600000' },
  201,
  key(),
);
await boss.put(`/v1/merchant/customers/${customers[1].id}/target-goal`, {
  goalAmountMinor: '5000000',
  goalDate: daysAgo(-90),
});

// ── the business's own entries, dated in the past weeks ──
const own = async (code, name, type) =>
  (await boss.post('/v1/merchant/ledger/accounts', { code, name, type })).accountId;
const pettyCash = await own('1910', 'Office petty cash', 'asset');
const capital = await own('3910', 'Owner’s capital', 'equity');
const rent = await own('6910', 'Office rent', 'expense');
const entry = (days, narrative, debit, credit, amountMinor) =>
  boss.post(
    '/v1/merchant/ledger/entries',
    {
      effectiveDate: daysAgo(days),
      narrative,
      lines: [
        { accountId: debit, side: 'debit', amountMinor },
        { accountId: credit, side: 'credit', amountMinor },
      ],
    },
    201,
    key(),
  );
await entry(21, 'Money the owner put in', pettyCash, capital, '50000000');
await entry(14, 'Rent for the Ikeja office', rent, pettyCash, '12000000');
await entry(7, 'Rent for the Yaba office', rent, pettyCash, '9000000');

// ── the customer who signs in (the phone app's side) ──
await boss.post(`/v1/merchant/customers/${customers[0].id}/app-invitation`, undefined, 202);
await call('POST', '/v1/auth/customer/invitation/accept', {
  body: {
    token: await mailedToken(customer.email, 'customer/accept'),
    email: customer.email,
    password: customer.password,
  },
  expect: 204,
});

// ── support: a ticket and its answer, which the relay turns into a notice for the owner ──
const ticket = await boss.post(
  '/v1/merchant/support/tickets',
  { category: 'account', subject: 'How do I add a third branch?', message: 'We open in Surulere soon.' },
  201,
  key(),
);
await platformSession.post(
  `/v1/platform/support/tickets/${ticket.id}/messages`,
  { message: 'Open Branches, then Add branch.' },
  204,
  key(),
);

await boss.end();
await platformSession.end();

const signIn = ({ email, password, factor }) => ({ email, password, ...(factor ? { factor } : {}) });
print({
  web: process.env.PREVIEW_ORIGIN ?? 'http://localhost:3000',
  business,
  platform: signIn(platform),
  owner: signIn(owner),
  cashier: signIn(cashier),
  agent: signIn(agents[0]),
  agent2: signIn(agents[1]),
  customer: signIn(customer),
});
