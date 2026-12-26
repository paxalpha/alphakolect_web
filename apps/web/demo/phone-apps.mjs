// Test accounts for the phone apps (docs/api/MOBILE_GUIDE.md): a synthetic business with an owner, an agent and a
// customer who can both sign in, one collection the business has approved and one still waiting.
// Run: node apps/web/demo/phone-apps.mjs
import { randomInt, randomUUID } from 'node:crypto';
import { call, mailedToken, newOwnerSession, print, synthetic, syntheticPassword } from './api.mjs';

const id = synthetic();
const business = `Synthetic MFI ${id}`;
const owner = { email: `owner-${id}@example.test`, password: syntheticPassword() };
const agent = { email: `agent-${id}@example.test`, password: syntheticPassword() };
const customer = {
  email: `customer-${id}@example.test`,
  password: syntheticPassword(),
  fullName: `Synthetic Customer ${id}`,
  phone: `080${String(randomInt(100_000_000)).padStart(8, '0')}`,
};

await call('POST', '/v1/auth/signup', { body: { ...owner, businessName: business }, expect: 202 });
await call('POST', '/v1/auth/email/verify', {
  body: { token: await mailedToken(owner.email, 'verify-email') },
  expect: 204,
});
const session = await newOwnerSession(owner.email, owner.password);
const branch = await session.post('/v1/merchant/branches', { name: 'Synthetic branch' });
// Any amount of at least NGN 500.00, with a fee of 1% of each collection.
const savingsPackage = await session.post('/v1/merchant/packages', {
  name: 'Synthetic daily savings',
  kind: 'flexible',
  amountMinor: '50000',
  feeRule: 'percentage',
  feeRateBp: 100,
});
await session.post('/v1/merchant/invitations', { email: agent.email, kind: 'agent' });
await call('POST', '/v1/auth/password/setup', {
  body: { token: await mailedToken(agent.email, 'set-password'), password: agent.password },
  expect: 204,
});

// The agent adds the customer, so the customer is theirs.
const { answer: signedIn } = await call('POST', '/v1/auth/agent/login', {
  body: { email: agent.email, password: agent.password },
  expect: 200,
});
const bearer = { Authorization: `Bearer ${signedIn.accessToken}` };
const { answer: added } = await call('POST', '/v1/agent/customers', {
  body: {
    branchId: branch.branchId,
    fullName: customer.fullName,
    phone: customer.phone,
    email: customer.email,
  },
  headers: bearer,
  expect: 201,
});
await session.put(`/v1/merchant/customers/${added.customerId}/enrolment`, {
  packageId: savingsPackage.packageId,
});

const collect = async (amountMinor) => {
  const { answer } = await call('POST', '/v1/agent/collections', {
    body: { customerId: added.customerId, amountMinor },
    headers: { ...bearer, 'Idempotency-Key': randomUUID() },
    expect: 201,
  });
  return answer;
};
const approved = await collect('100000');
await session.post('/v1/merchant/remittances', {
  agentMembershipId: signedIn.session.membershipId,
  collectionIds: [approved.collectionId],
  cashMinor: '100000',
});
await collect('50000');

// The invitation: the app takes the token from the emailed link, as the customer's app will.
await session.post(`/v1/merchant/customers/${added.customerId}/app-invitation`, undefined, 202);
await call('POST', '/v1/auth/customer/invitation/accept', {
  body: {
    token: await mailedToken(customer.email, 'customer/accept'),
    email: customer.email,
    password: customer.password,
  },
  expect: 204,
});
await session.end();

// Proof that both accounts work before their details are printed.
const { answer: asCustomer } = await call('POST', '/v1/auth/customer/login', {
  body: { email: customer.email, password: customer.password },
  expect: 200,
});
const { answer: savings } = await call('GET', '/v1/customer/savings', {
  headers: { Authorization: `Bearer ${asCustomer.accessToken}` },
  expect: 200,
});
if (savings.awaitingConfirmation.amountMinor !== '50000')
  throw new Error('the customer does not see the collection that is waiting');

print({ business, agent, customer, owner: { ...owner, factor: session.factor } });
