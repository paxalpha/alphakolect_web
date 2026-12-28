import { test } from '@playwright/test';
import { check } from './capture';
import { deactivatedAgent } from './release-deactivated-agent';
import { deactivatedCustomer } from './release-deactivated-customer';
import { keysAndTouch } from './release-keys-touch';
import { isolation } from './release-isolation';
import { lostAndDouble } from './release-lost';
import { manyCollections } from './release-many';
import { reconcile } from './reconcile';
import { removal } from './release-removal';
import { restored } from './release-restored';
import { sessions } from './release-sessions';
import { business, type Business } from './release-setup';
import { withdrawn } from './release-withdrawn';

// The checks asked of release candidate 2, in a business and on a server of their own.

test('release checks', async ({ browser, request, playwright }) => {
  test.setTimeout(30 * 60_000);
  const b = await business(browser, request, playwright);
  const parts: [string, (b: Business) => Promise<void>][] = [
    ['isolation', (business) => isolation(business, request)],
    ['deactivated agent', deactivatedAgent],
    ['rights withdrawn', withdrawn],
    ['sessions', sessions],
    ['more than 200 collections', manyCollections],
    ['removal', removal],
    ['deactivated customer', deactivatedCustomer],
    ['lost connection and double press', lostAndDouble],
    ['keyboard and touch', keysAndTouch],
    ['restored customer', restored],
    ['reconciliation', (business) => reconcile(business.o)],
  ];
  // One part failing to run must not hide the others; it is a fault until looked at.
  for (const [name, part] of parts) {
    try {
      await part(b);
    } catch (error) {
      check(`the ${name} checks ran to the end`, false, String(error).split('\n').slice(0, 6).join(' | '));
    }
  }
});
