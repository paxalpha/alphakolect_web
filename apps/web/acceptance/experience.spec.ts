import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, firefox, test, webkit, type Page } from '@playwright/test';
import { enterRecoveryCode, enterSignIn, heading, type SignInAs } from '../e2e/support/browser';
import { mailedToken, person } from '../e2e/support/synthetic';
import { api, enter, newBusiness, patiently, type Customer } from './support/business';
import { reconcile } from './support/reconcile';
import { area, secret, type Area, type Scenario } from './support/record';

// Business management and the experience of using it (accept/experience): the real pages at the widths people use,
// by keyboard, with long names and many rows, with nothing yet, at 200% zoom and with wrong input. What apps/web/e2e
// already proves is named in proven-elsewhere.md rather than done again.

const BASE = 'http://localhost:3000';
const WIDTHS = [390, 768, 1280];

/** What is wrong with the page as it is laid out now. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const faults: string[] = [];
    const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (wide > 1) faults.push(`scrolls sideways by ${wide}px`);
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const scrolls = (el: Element) => {
      for (let up = el.parentElement; up; up = up.parentElement)
        if (/auto|scroll/.test(getComputedStyle(up).overflowX)) return true;
      return false;
    };
    const named = (el: Element) =>
      `${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute('name') || '').trim().slice(0, 40)}"`;
    const controls = [...document.querySelectorAll('button, input, select, textarea, a[href]')].filter(
      visible,
    );
    for (const el of controls) {
      const box = el.getBoundingClientRect();
      if (box.right > document.documentElement.clientWidth + 1 && !scrolls(el))
        faults.push(`cut off at the right: ${named(el)}`);
      // WCAG 2.5.8: 24px, except a link inside a sentence, and a box whose whole label line is pressable.
      const inLine = el.tagName === 'A' && getComputedStyle(el).display === 'inline';
      const ticked = el.matches('input[type=checkbox], input[type=radio]') && el.closest('label') !== null;
      if (!inLine && !ticked && (box.height < 24 || box.width < 24))
        faults.push(`smaller than 24px: ${named(el)} ${Math.round(box.width)}x${Math.round(box.height)}`);
    }
    for (let i = 0; i < controls.length; i++)
      for (let j = i + 1; j < controls.length; j++) {
        const [a, b] = [controls[i]!, controls[j]!];
        if (a.contains(b) || b.contains(a)) continue;
        // A link that wraps has a box for each line: one box around both would seem to cover its neighbours.
        const covered = [...a.getClientRects()].some((p) =>
          [...b.getClientRects()].some(
            (q) =>
              Math.min(p.right, q.right) - Math.max(p.left, q.left) > 4 &&
              Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 4,
          ),
        );
        if (covered) faults.push(`overlap: ${named(a)} and ${named(b)}`);
      }
    return [...new Set(faults)].slice(0, 12);
  });
}

/** Names, headings and contrast, read from the page. No checking library is a dependency of this project. */
async function accessibility(page: Page) {
  return page.evaluate(() => {
    const faults: string[] = [];
    const visible = (el: Element) =>
      el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden';
    for (const el of [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(
      visible,
    )) {
      const field = el as HTMLInputElement;
      if (
        !field.labels?.length &&
        !field.getAttribute('aria-label') &&
        !field.getAttribute('aria-labelledby')
      )
        faults.push(`field without a label: ${field.name || field.type}`);
    }
    for (const el of [...document.querySelectorAll('button, a[href]')].filter(visible))
      if (
        !el.textContent?.trim() &&
        !el.getAttribute('aria-label') &&
        !el.querySelector('img[alt]:not([alt=""])')
      )
        faults.push(`${el.tagName.toLowerCase()} without a name`);
    const levels = [...document.querySelectorAll('h1, h2, h3, h4')]
      .filter(visible)
      .map((h) => Number(h.tagName[1]));
    if (levels.filter((level) => level === 1).length !== 1)
      faults.push(`${levels.filter((l) => l === 1).length} h1`);
    levels.forEach((level, i) => {
      if (i > 0 && level > levels[i - 1]! + 1)
        faults.push(`heading level jumps from h${levels[i - 1]} to h${level}`);
    });
    if (!document.querySelector('main')) faults.push('no main landmark');
    if (!document.title.trim()) faults.push('no page title');

    const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const light = ([r = 0, g = 0, b = 0]: number[]) => {
      const part = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
    };
    const behind = (el: Element): number[] => {
      for (let up: Element | null = el; up; up = up.parentElement) {
        const colour = rgb(getComputedStyle(up).backgroundColor);
        if (colour.length && (colour[3] ?? 1) > 0.5) return colour;
      }
      return [255, 255, 255];
    };
    for (const el of [...document.querySelectorAll('body *')].filter(visible)) {
      const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!words || el.closest('button:disabled, fieldset:disabled, option')) continue;
      const style = getComputedStyle(el);
      const [a, b] = [light(rgb(style.color)), light(behind(el))].sort((x, y) => y - x) as [number, number];
      const ratio = (a + 0.05) / (b + 0.05);
      const large =
        parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && +style.fontWeight >= 700);
      if (ratio < (large ? 3 : 4.5))
        faults.push(`contrast ${ratio.toFixed(1)}: "${el.textContent!.trim().slice(0, 30)}"`);
    }
    return [...new Set(faults)].slice(0, 12);
  });
}

/** By keyboard alone: every stop can be seen, and is marked. */
async function keyboard(page: Page) {
  const faults: string[] = [];
  const stops: string[] = [];
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        name: `${el.tagName.toLowerCase()} ${(el.textContent || el.getAttribute('name') || '').trim().slice(0, 30)}`,
        seen: box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0',
        // A date field highlights the part being typed; its own outline is not what marks it (see date-focused.png).
        marked:
          style.outlineStyle !== 'none' ||
          style.boxShadow !== 'none' ||
          el.matches('input[type=date], input[type=datetime-local]'),
      };
    });
    if (!at) continue;
    if (stops.length > 3 && at.name === stops[0]) break;
    stops.push(at.name);
    if (!at.seen) faults.push(`focus goes somewhere unseen: ${at.name}`);
    if (!at.marked) faults.push(`no visible focus: ${at.name}`);
  }
  return { faults: [...new Set(faults)].slice(0, 8), stops: stops.length };
}

/** One page: its layout at each width and at 200% zoom, its names and contrast, and the way through it by keyboard. */
async function sweep(run: Area, page: Page, id: string, path: string, start: string) {
  await run.scenario(
    {
      id,
      title: `The page ${path.replace(/[0-9a-f-]{36}/, ':id')}`,
      start,
      expected:
        'at 390, 768, 1280 and 200% zoom: no sideways scrolling, nothing cut off or overlapping, controls at least 24px; named fields, one h1, contrast 4.5:1; every Tab stop seen and marked',
    },
    async (s) => {
      s.watch(page);
      for (const [label, width, height] of [
        ...WIDTHS.map((w) => [String(w), w, 900] as const),
        // 200% zoom of a 1280 x 900 window.
        ['zoom200', 640, 450] as const,
      ]) {
        await page.setViewportSize({ width, height });
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        await s.shot(page, label);
        const faults = await layout(page);
        s.check(faults.length === 0, `${label}: ${faults.join('; ') || 'layout as expected'}`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const names = await accessibility(page);
      s.check(names.length === 0, `names, headings, contrast: ${names.join('; ') || 'as expected'}`);
      const keys = await keyboard(page);
      s.check(
        keys.faults.length === 0,
        `keyboard: ${keys.faults.join('; ') || `${keys.stops} stops, all marked`}`,
      );
      // A date field marks the part being typed rather than its outline: a picture of one that has the focus.
      const date = page.locator('input[type=date], input[type=datetime-local]').first();
      if (await date.count()) {
        await date.focus();
        await s.shot(page, 'date-focused');
      }
    },
  );
}

/** Presses a form's button with nothing filled in, and reads what the person is told. */
async function emptyForm(run: Area, page: Page, id: string, path: string, button: string | RegExp) {
  await run.scenario(
    {
      id,
      title: `Nothing filled in on ${path}, then ${String(button)}`,
      start: 'the form as it opens',
      expected: 'a message saying what to do',
    },
    async (s) => {
      s.watch(page);
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const press = page.getByRole('button', { name: button }).first();
      // A button that cannot be pressed yet is judged from the picture: it is not a press with no answer.
      if (await press.isDisabled()) {
        await s.shot(page, 'disabled');
        s.check(true, 'the button is disabled until the form can be sent');
        return 'the button is disabled until the form can be sent';
      }
      await press.click({ timeout: 10_000 });
      await page.waitForTimeout(500);
      const said = await page.evaluate(() => {
        const alerts = [
          ...document.querySelectorAll('[role=alert]:not(#__next-route-announcer__), [role=status]'),
        ];
        const native = [
          ...document.querySelectorAll<HTMLInputElement>('input:invalid, textarea:invalid, select:invalid'),
        ];
        return [
          ...alerts.map((el) => el.textContent!.trim()),
          ...native
            .slice(0, 1)
            .map((el) => `the browser's own bubble on ${el.name}: ${el.validationMessage}`),
        ].filter(Boolean);
      });
      await s.shot(page, 'said');
      s.check(said.length > 0, `told: ${said.join(' | ') || 'nothing'}`);
      return said.join(' | ');
    },
  );
}

const PROVEN = `# Proven elsewhere, so not done again here (apps/web/e2e, run by web-e2e.yml)

| Item | Where |
|---|---|
| A business registers and sets up: branch, package, staff, agent, customer | onboarding.spec.ts, journey.spec.ts |
| Roles, and a role change taking effect | role-management.spec.ts, refusals.spec.ts |
| Branches: create, rename, archive, restore | refusals.spec.ts |
| Packages: rename, archive, restore with enrolments kept | savings-package-management.spec.ts |
| Staff and invitations | staff-management.spec.ts |
| Agents | agent-management.spec.ts |
| Customers: add, assign, deactivate, remove | customer-management.spec.ts, customer-anonymisation.spec.ts |
| Business settings | business-settings.spec.ts |
| Support tickets; announcements | support-tickets.spec.ts, support-announcements.spec.ts |
| Platform administration of a business, and billing | platform-administration.spec.ts |
`;

const PUBLIC_PAGES = [
  '/',
  '/about',
  '/contact',
  '/financial',
  '/for-agents',
  '/for-customers',
  '/signup',
  '/login',
  '/forgot-password',
  '/platform/login',
  '/agent',
];

const STAFF_PAGES = [
  ['dashboard', '/dashboard'],
  ['customers', '/customers'],
  ['customer-new', '/customers/new'],
  ['collections', '/collections'],
  ['remittances', '/remittances'],
  ['branches', '/branches'],
  ['staff', '/staff'],
  ['agents', '/agents'],
  ['roles', '/roles'],
  ['setup', '/setup'],
  ['settings', '/settings'],
  ['support', '/support'],
  ['notifications', '/notifications'],
  ['audit', '/audit'],
  ['ledger', '/ledger'],
  ['periods', '/ledger/periods'],
  ['reports', '/ledger/reports'],
  ['journal-new', '/ledger/entries/new'],
  ['subscription', '/subscription'],
  ['password', '/password'],
  ['loans', '/loans'],
  ['investments', '/investments'],
] as const;

const PLATFORM_PAGES = [
  '/platform',
  '/platform/merchants',
  '/platform/billing',
  '/platform/staff',
  '/platform/support',
  '/platform/support/content',
  '/platform/audit',
  '/platform/jobs',
  '/platform/notifications',
  '/platform/password',
];

const long =
  'Oluwaseunfunmitan Adebayo-Ogunleye Chukwuemeka Nnamdi of the Lower Market Traders Cooperative Society';
const two = (n: number) => String(n).padStart(2, '0');

test('experience', async ({ browser, request, playwright }) => {
  const run = area('experience');
  run.file('proven-elsewhere.md', PROVEN);
  const signedOut = await (await browser.newContext({ baseURL: BASE })).newPage();

  for (const [i, path] of PUBLIC_PAGES.entries())
    await sweep(run, signedOut, `E-P${two(i + 1)}`, path, 'signed out');
  await emptyForm(run, signedOut, 'E-W01', '/signup', /sign up|create/i);
  await emptyForm(run, signedOut, 'E-W02', '/login', 'Sign in');
  await emptyForm(run, signedOut, 'E-W03', '/forgot-password', /send|reset/i);

  // Signing up on the pages themselves, which the harness otherwise does through the API.
  await run.scenario(
    {
      id: 'E-R01',
      title: 'A business registers on the pages, from nothing',
      start: 'no account',
      expected: 'sign up, verify by the mailed link, set up the second factor, the dashboard',
    },
    async (s) => {
      const owner: SignInAs & { business: string } = { ...person('experience'), owner: true };
      secret(owner.password);
      s.watch(signedOut);
      await signedOut.goto('/signup');
      await signedOut.getByLabel(/business name/i).fill(owner.business);
      await signedOut.getByLabel(/email/i).fill(owner.email);
      await signedOut.getByLabel('New password').fill(owner.password);
      await signedOut.getByLabel('Repeat the password').fill(owner.password);
      await signedOut.getByRole('button', { name: /sign up|create/i }).click();
      await signedOut.waitForTimeout(2000);
      await s.shot(signedOut, 'sent');
      const token = await mailedToken(request, owner.email, 'verify-email');
      secret(token);
      await signedOut.goto(`/verify-email#token=${token}`);
      await signedOut.getByRole('button').first().click();
      await signedOut.waitForTimeout(2000);
      await s.shot(signedOut, 'verified');
      await enter(signedOut, owner, owner.business);
      await s.shot(signedOut, 'dashboard');
      s.check(true, 'reached the dashboard');
    },
  );
  await signedOut.context().close();

  const b = await newBusiness({ browser, request, playwright }, 'experience');
  const page = b.page;
  for (const [i, [, path]] of STAFF_PAGES.entries())
    await sweep(
      run,
      page,
      `E-N${two(i + 1)}`,
      path,
      'the owner of a business with a branch and a package, nothing else',
    );

  await emptyForm(run, page, 'E-W04', '/setup', 'Add the branch');
  await emptyForm(run, page, 'E-W05', '/setup', 'Add the package');
  await emptyForm(run, page, 'E-W06', '/roles', /add|create/i);
  await emptyForm(run, page, 'E-W07', '/staff', /invit|send/i);
  await emptyForm(run, page, 'E-W08', '/customers/new', 'Save customer');
  await emptyForm(run, page, 'E-W09', '/support', /send|ask|open/i);
  await emptyForm(run, page, 'E-W10', '/settings', /rename|save/i);
  await emptyForm(run, page, 'E-W11', '/password', /change|save/i);
  await emptyForm(run, page, 'E-W12', '/ledger/entries/new', /review/i);

  // Long names and many rows.
  const branchId = await b.branch(long);
  await api(page, 'POST', '/v1/merchant/packages', {
    // The longest a package's name may be.
    name: long.slice(0, 80),
    kind: 'flexible',
    amountMinor: '50000',
    feeRule: 'percentage',
    feeRateBp: 100,
  });
  const roleId = await b.role(long, ['merchant.customers.read', 'merchant.savings.read']);
  const cashierRole = await b.role('Cashier', [
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.withdrawals.create',
    'merchant.remittances.approve',
  ]);
  const cashier = await b.join('cashier', 'Invented Cashier', { kind: 'staff', roleId: cashierRole });
  await b.join('clerk', long.slice(0, 100), { kind: 'staff', roleId, branchId });
  const agent = await b.join('agent', long.slice(0, 100), { kind: 'agent' });
  const customers: Customer[] = [];
  for (let i = 0; i < 30; i++) customers.push(await b.customer(agent));
  const longCustomer = (
    await api(page, 'POST', '/v1/merchant/customers', {
      branchId,
      agentMembershipId: agent.membershipId,
      fullName: long,
      nickname: long.slice(0, 60),
      phone: `+23480${String(Date.now()).slice(-8)}`,
      address: `${long}, ${long}`.slice(0, 300),
    })
  ).customerId as string;
  const first = await b.collect(agent, customers[0]!.id, '100000');
  await b.handIn(agent, [first], '100000');
  for (const c of customers.slice(0, 6)) await b.collect(agent, c.id, '250000');

  for (const [i, [, path]] of STAFF_PAGES.entries())
    await sweep(run, page, `E-F${two(i + 1)}`, path, 'long names, 31 customers, collections waiting');
  for (const [i, path] of [
    `/customers/${longCustomer}`,
    `/customers/${customers[0]!.id}`,
    `/branches/${branchId}`,
    `/roles/${roleId}`,
    `/agents/${agent.membershipId}`,
  ].entries())
    await sweep(run, page, `E-D${two(i + 1)}`, path, 'long names and history');

  // What a cashier and an agent see.
  const till = await b.open({ baseURL: BASE });
  // Someone who may approve cash needs a second factor, as an owner does.
  await enter(till, { ...cashier, owner: true }, b.name);
  for (const [i, path] of [
    '/dashboard',
    '/customers',
    '/remittances',
    `/customers/${customers[0]!.id}`,
    '/staff',
  ].entries())
    await sweep(run, till, `E-C${two(i + 1)}`, path, 'a cashier');

  const field = await b.open({ baseURL: BASE });
  await run.scenario(
    {
      id: 'E-A01',
      title: 'An agent signs in on a phone',
      start: 'the agent page at 390px',
      expected: 'the agent reaches their page, which fits',
    },
    async (s) => {
      s.watch(field);
      await field.setViewportSize({ width: 390, height: 844 });
      await field.goto('/agent');
      await field.getByLabel('Email').fill(agent.email);
      await field.getByLabel('Password').fill(agent.password);
      await field.getByRole('button', { name: /sign in/i }).click();
      await field.waitForLoadState('networkidle');
      await field.waitForTimeout(1500);
      await s.shot(field, 'signed-in');
      const faults = await layout(field);
      s.check(faults.length === 0, faults.join('; ') || 'layout as expected');
      const names = await accessibility(field);
      s.check(names.length === 0, names.join('; ') || 'names, headings and contrast as expected');
    },
  );

  await platformPages(run, await b.open({ baseURL: BASE }));
  await otherEngines(run, b.owner, b.name);

  await reconcile(run, b, 'E-99');
  await b.close();
  expect(run.faults()).toEqual([]);
});

/** Only on the CI container, whose platform and every business in it are invented: never on a shared preview. */
async function platformPages(run: Area, page: Page) {
  if (process.env.CODESPACE_NAME !== 'ci-preview') {
    run.file('platform-not-tested.md', 'The platform pages were not swept: this is not the CI container.\n');
    return;
  }
  const accounts = JSON.parse(readFileSync('../../.devcontainer/.preview/accounts.json', 'utf8')) as {
    platform: SignInAs;
  };
  const admin = accounts.platform;
  secret(admin.password, admin.factor?.secret, ...(admin.factor?.recoveryCodes ?? []));
  await run.scenario(
    {
      id: 'E-S00',
      title: 'The platform administrator signs in',
      start: 'the invented administrator of this container',
      expected: 'the platform console',
    },
    async (s) => {
      s.watch(page);
      await page.goto('/platform/login');
      await page.getByLabel('Email').fill(admin.email);
      await page.getByLabel('Password').fill(admin.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await enterRecoveryCode(page, admin.factor!);
      await expect(page).toHaveURL(/\/platform$/);
      s.check(true, 'signed in');
    },
  );
  for (const [i, path] of PLATFORM_PAGES.entries())
    await sweep(run, page, `E-S${two(i + 1)}`, path, 'the platform administrator');
}

/** The main paths in Firefox and WebKit. */
async function otherEngines(run: Area, owner: SignInAs, business: string) {
  execFileSync('pnpm', ['exec', 'playwright', 'install', '--with-deps', 'firefox', 'webkit'], {
    stdio: 'inherit',
    timeout: 15 * 60_000,
  });
  for (const [id, name, engine] of [
    ['E-B01', 'firefox', firefox],
    ['E-B02', 'webkit', webkit],
  ] as const) {
    await run.scenario(
      {
        id,
        title: `The main paths in ${name}`,
        start: 'signed out, 390px',
        expected: 'the public pages, sign-in and the main pages work and fit',
      },
      async (s: Scenario) => {
        const browser = await engine.launch();
        const page = await browser.newPage({ baseURL: BASE, viewport: { width: 390, height: 844 } });
        s.watch(page);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const look = async (path: string) => {
          await page.goto(path);
          await page.waitForLoadState('networkidle');
          await s.shot(page, path.replaceAll('/', '-') || 'home');
          const faults = await layout(page);
          s.check(faults.length === 0, `${path}: ${faults.join('; ') || 'fits'}`);
        };
        try {
          for (const path of ['/', '/signup', '/login']) await look(path);
          await patiently(
            async () => {
              await enterSignIn(page, owner);
              await expect(page).toHaveURL(/\/login\/code$/);
            },
            () => page.getByText('Too many attempts').first().isVisible(),
          );
          await enterRecoveryCode(page, owner.factor!);
          // WebKit keeps no Secure cookie from plain http, so it can only be taken to the sign-in here.
          const kept = (await page.context().cookies()).some((c) => c.name === '__Secure-ak_csrf');
          if (name === 'webkit' && !kept) {
            run.file(
              'webkit-limit.md',
              'WebKit keeps no Secure cookie over http://localhost: signed-in pages need HTTPS.\n',
            );
          } else {
            await expect(heading(page, business)).toBeVisible();
            for (const path of ['/customers', '/customers/new', '/collections', '/remittances', '/setup'])
              await look(path);
          }
          s.check(errors.length === 0, errors.join('; ') || 'no script error');
        } finally {
          await browser.close();
        }
      },
    );
  }
}
