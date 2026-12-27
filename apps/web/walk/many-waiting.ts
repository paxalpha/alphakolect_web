import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { agentSession } from '../e2e/support/demo';
import { check, note, step } from './capture';

type Session = Awaited<ReturnType<typeof agentSession>>;

/** More than a page of collections waiting: the dashboard says so without counting them all. */
export async function manyWaiting(owner: Page, sessions: Session[], customerIds: string[][]) {
  let recorded = 0;
  for (const [agent, session] of sessions.entries())
    for (const customerId of customerIds[agent]!) {
      const res = await session.collect(customerId, '50000', randomUUID());
      if (res.collectionId) recorded += 1;
      else note('seed-refused.txt', `more collections ${agent}: ${res.status} ${res.code}`);
    }
  note('day.txt', `more collections recorded: ${recorded}`);
  let said = false;
  await step(owner, 'h0-dashboard-over-a-hundred', async () => {
    await owner.goto('/dashboard');
    await expect(owner.getByRole('link', { name: 'Awaiting approval: 100 or more' })).toBeVisible();
    said = true;
  });
  check('over a hundred waiting is shown as "100 or more"', said, `${recorded} more recorded`);
}
