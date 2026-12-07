// A synthetic business ready for the demonstration: its owner, one branch, one savings package and one agent.
// Prints the sign-in details of the people it made up, the owner's second factor included. Run: node apps/web/demo/seed.mjs
import { call, mailedToken, newOwnerSession, print, synthetic, syntheticPassword } from './api.mjs';

const id = synthetic();
const business = `Synthetic MFI ${id}`;
const owner = { email: `owner-${id}@example.test`, password: syntheticPassword() };
const agent = { email: `agent-${id}@example.test`, password: syntheticPassword() };

await call('POST', '/v1/auth/signup', { body: { ...owner, businessName: business }, expect: 202 });
await call('POST', '/v1/auth/email/verify', {
  body: { token: await mailedToken(owner.email, 'verify-email') },
  expect: 204,
});

const session = await newOwnerSession(owner.email, owner.password);
await session.post('/v1/merchant/branches', { name: 'Synthetic branch' });
// Any amount of at least NGN 500.00, with a fee of 1% of each collection.
const savingsPackage = await session.post('/v1/merchant/packages', {
  name: 'Synthetic daily savings',
  kind: 'flexible',
  amountMinor: '50000',
  feeRule: 'percentage',
  feeRateBp: 100,
});
await session.post('/v1/merchant/invitations', { email: agent.email, kind: 'agent' });
// A new person: the invitation is the link with which they choose their password, and doing so joins them.
await call('POST', '/v1/auth/password/setup', {
  body: { token: await mailedToken(agent.email, 'set-password'), password: agent.password },
  expect: 204,
});
await session.end();

// The owner's key and recovery codes are printed for the one demonstrating: type the key into an authenticator app, or
// use one recovery code per sign-in.
print({ business, owner: { ...owner, factor: session.factor }, agent, packageName: savingsPackage.name });
