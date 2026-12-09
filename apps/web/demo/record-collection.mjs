// The agent's step of the demonstration: records one cash collection from one of the agent's own customers.
//   AGENT_EMAIL=… AGENT_PASSWORD=… node apps/web/demo/record-collection.mjs "<customer name or phone>" <amount in kobo>
// The password comes from the environment, never the command line. The agent's token lives in this process only.
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { call, print } from './api.mjs';

const [customer, amountMinor] = process.argv.slice(2);
const { AGENT_EMAIL: email, AGENT_PASSWORD: password } = process.env;
if (!customer || !/^[1-9][0-9]*$/.test(amountMinor ?? '') || !email || !password)
  throw new Error('usage: AGENT_EMAIL, AGENT_PASSWORD; arguments: <customer name or phone> <amount in kobo>');

const { answer: signedIn } = await call('POST', '/v1/auth/agent/login', {
  body: { email, password },
  expect: 200,
});
if (signedIn.status !== 'authenticated') throw new Error('this agent belongs to more than one business');
const headers = { Authorization: `Bearer ${signedIn.accessToken}` };

try {
  const { answer: found } = await call('GET', `/v1/agent/customers?search=${encodeURIComponent(customer)}`, {
    headers,
    expect: 200,
  });
  if (found.items.length !== 1) throw new Error(`${found.items.length} of the agent's customers match`);
  const { answer: collection } = await call('POST', '/v1/agent/collections', {
    body: { customerId: found.items[0].customerId, amountMinor },
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    expect: 201,
  });
  print({ collectionId: collection.collectionId, status: collection.status });
} finally {
  await call('POST', '/v1/auth/logout', { headers, expect: 204 });
}
