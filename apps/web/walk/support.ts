import { expect, type Page } from '@playwright/test';
import { all } from './api';
import { check, step } from './capture';

const SUBJECT = 'Our hand-in total looks short by one collection';

/** A ticket raised on the screen, answered by the platform, and answered back. */
export async function support(owner: Page, platform: Page) {
  await step(owner, 'e7-support-ticket-filled-in', async () => {
    await owner.goto('/support');
    await owner.getByLabel('Subject').fill(SUBJECT);
    await owner.getByLabel('Message').fill('Please check the hand-in of this morning with us.');
  });
  await step(owner, 'e8-support-ticket-sent', async () => {
    await owner.getByRole('button', { name: 'Send ticket' }).click();
    await expect(owner.getByText(SUBJECT).first()).toBeVisible();
  });
  const ticket = (await all(owner, '/v1/merchant/support/tickets')).find((t) => t.subject === SUBJECT);
  const reply = async (page: Page, name: string, path: string, text: string) =>
    step(page, name, async () => {
      await page.goto(path);
      await page.getByLabel('Your reply').fill(text);
      await page.getByRole('button', { name: 'Send reply' }).click();
      await expect(page.getByText(text).first()).toBeVisible();
    });
  await reply(
    platform,
    'e9-support-platform-reply',
    `/platform/support/${ticket?.id}`,
    'Which collection is it?',
  );
  await reply(owner, 'e9a-support-owner-reply', `/support/${ticket?.id}`, 'The second one, from the gate.');
  check(
    'support: a ticket is raised and answered both ways',
    await owner.getByText('Which collection is it?').first().isVisible(),
    String(ticket?.id),
  );
}
