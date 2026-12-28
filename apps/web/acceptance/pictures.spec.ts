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
  await b.close();
});
