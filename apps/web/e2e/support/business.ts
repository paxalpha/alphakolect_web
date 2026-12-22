import { randomBytes, randomInt } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { call } from './browser';

// Customers of a seeded business, set up through the API as the signed-in owner: the screens for it have their own
// test (journey.spec.ts).

type Listed<T> = { items: T[] };

export async function listed<T>(page: Page, path: string): Promise<T[]> {
  const answer = await call(page, 'GET', path);
  expect(answer.status, path).toBe(200);
  return (answer.body as Listed<T>).items;
}

export async function setUp(page: Page, agentEmail: string) {
  const [branch] = await listed<{ branchId: string }>(page, '/v1/merchant/branches');
  const [savingsPackage] = await listed<{ packageId: string }>(page, '/v1/merchant/packages');
  const members = await listed<{ membershipId: string; email: string }>(page, '/v1/merchant/members');
  const agentMembershipId = members.find((member) => member.email === agentEmail)!.membershipId;
  return { branchId: branch!.branchId, packageId: savingsPackage!.packageId, agentMembershipId };
}

/** A customer of the seeded agent, on the seeded package. */
export async function enrolledCustomer(page: Page, ids: Awaited<ReturnType<typeof setUp>>) {
  const id = randomBytes(5).toString('hex');
  const name = `Synthetic Saver ${id}`;
  const created = await call(page, 'POST', '/v1/merchant/customers', {
    branchId: ids.branchId,
    agentMembershipId: ids.agentMembershipId,
    fullName: name,
    phone: `+23481${randomInt(10_000_000, 99_999_999)}`,
  });
  expect(created.status).toBe(201);
  const customerId = (created.body as { customerId: string }).customerId;
  const enrolled = await call(page, 'PUT', `/v1/merchant/customers/${customerId}/enrolment`, {
    packageId: ids.packageId,
  });
  expect(enrolled.status).toBe(200);
  return { customerId, name };
}
