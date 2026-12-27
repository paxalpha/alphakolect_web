import { test } from '@playwright/test';
import { deactivatedAgent } from './release-deactivated-agent';
import { business } from './release-setup';
import { withdrawn } from './release-withdrawn';

// The checks asked of release candidate 2, in a business and on a server of their own.

test('release checks', async ({ browser, request, playwright }) => {
  const b = await business(browser, request, playwright);
  await deactivatedAgent(b);
  await withdrawn(b);
});
