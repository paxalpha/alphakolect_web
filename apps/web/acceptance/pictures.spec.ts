import { test } from '@playwright/test';
import { newBusiness } from './support/business';
import { area, type Scenario } from './support/record';

// Pictures only, for the owner's comparison of the menu and the customer page before and after.
test('pictures', async ({ browser, request, playwright }) => {
  const run = area('pictures');
  const b = await newBusiness({ browser, request, playwright }, 'pictures');
  const agent = await b.join('agent', 'Invented Agent', { kind: 'agent' });
  const customer = await b.customer(agent);
  const first = await b.collect(agent, customer.id, '100000');
  await b.handIn(agent, [first], '100000');
  await b.collect(agent, customer.id, '250000');

  const shots: [string, string, string, number, number][] = [
    ['P-01', 'menu-320', '/dashboard', 320, 720],
    ['P-02', 'menu-390', '/dashboard', 390, 844],
    ['P-03', 'menu-zoom200', '/dashboard', 640, 450],
    ['P-04', 'menu-1280', '/dashboard', 1280, 800],
    ['P-05', 'customer-390', `/customers/${customer.id}`, 390, 844],
    ['P-06', 'customer-1280', `/customers/${customer.id}`, 1280, 800],
  ];
  for (const [id, title, path, width, height] of shots)
    await run.scenario(
      { id, title, start: `${path} at ${width}px`, expected: 'a picture' },
      async (s: Scenario) => {
        await b.page.setViewportSize({ width, height });
        await b.page.goto(path);
        await b.page.waitForLoadState('networkidle');
        await s.shot(b.page, title);
        s.check(true, 'taken');
      },
    );
  // The lines a person must not miss, beside the quieter buttons.
  const savings = '**/v1/merchant/customers/*/savings';
  const again = () => b.page.getByRole('button', { name: 'Try again' }).first();
  const states: [string, string, () => Promise<void>][] = [
    [
      'P-07',
      'refused-withdrawal',
      async () => {
        await b.page.getByLabel('Action').selectOption('savings');
        await b.page.getByLabel('Movement amount (NGN)').fill('999999');
        await b.page.getByRole('button', { name: 'Review movement' }).click();
        await b.page.getByRole('button', { name: 'Confirm withdrawal record' }).click();
        await b.page.getByRole('alert').filter({ hasText: /\w/ }).first().waitFor();
      },
    ],
    [
      'P-08',
      'out-of-date',
      async () => {
        await b.page.route(savings, (route) => route.abort());
        await b.page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
        await again().waitFor({ timeout: 45_000 });
      },
    ],
    [
      'P-09',
      'could-not-load',
      async () => {
        await b.page.route(savings, (route) => route.abort());
        await b.page.reload();
        await again().waitFor({ timeout: 45_000 });
      },
    ],
  ];
  for (const [id, title, act] of states)
    await run.scenario(
      { id, title, start: 'the customer page at 390px', expected: 'a picture of the message' },
      async (s: Scenario) => {
        await b.page.unroute(savings);
        await b.page.setViewportSize({ width: 390, height: 844 });
        await b.page.goto(`/customers/${customer.id}`);
        await b.page.waitForLoadState('networkidle');
        await act();
        await s.shot(b.page, title);
        s.check(true, 'taken');
      },
    );
  await b.close();
});
