import { expect, test } from '@playwright/test';
import { call, enterSignIn, heading, signIn } from './support/browser';
import { seed } from './support/demo';
import { mailedToken, newBusiness } from './support/synthetic';

test('an owner signs in, sees only their business, keeps no token, renews and signs out', async ({
  page,
  request,
}) => {
  const owner = await newBusiness(request, 'owner');

  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login$/);

  await enterSignIn(page, { ...owner, password: 'not the password at all' });
  await expect(page.getByRole('alert').filter({ hasText: 'not right' })).toBeVisible();

  await signIn(page, owner, owner.business);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Public navigation' })).toBeVisible();
  await expect(page.getByText(owner.business, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await page.goto('/dashboard');
  await expect(heading(page, owner.business)).toBeVisible();

  // The recovery codes were shown once: coming back to the set-up shows none and makes no new key.
  await page.getByRole('link', { name: 'Second factor' }).click();
  await page.getByRole('button', { name: 'Set up the second factor' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'already set up' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Recovery codes' })).toHaveCount(0);
  await expect(page.getByText('Key:')).toHaveCount(0);
  await page.goto('/dashboard');
  await expect(heading(page, owner.business)).toBeVisible();

  const kept = await page.evaluate(() => ({
    local: window.localStorage.length,
    session: window.sessionStorage.length,
    cookies: document.cookie,
  }));
  expect(kept.local).toBe(0);
  expect(kept.session).toBe(0);
  expect(kept.cookies).not.toContain('__Secure-ak_at');
  expect(kept.cookies).not.toContain('__Secure-ak_rt');

  // The server refuses a change without the CSRF header, whatever the page does.
  const forged = await call(page, 'POST', '/v1/merchant/roles', { name: 'forged' }, { csrf: false });
  expect(forged.status).toBe(403);
  expect(forged.body.error.code).toBe('CSRF_FAILED');

  // The access token is gone (as after 15 minutes): the session is renewed without asking again.
  await page.context().clearCookies({ name: '__Secure-ak_at' });
  await page.reload();
  await expect(heading(page, owner.business)).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login$/);
});

test('a person with two businesses chooses one before any session exists', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const first = await newBusiness(request, 'first');
  const second = await newBusiness(request, 'second');

  // The second owner invites the first as staff, in a browser of their own.
  const other = await browser.newContext();
  const inviter = await other.newPage();
  await signIn(inviter, second, second.business);
  const role = await call(inviter, 'POST', '/v1/merchant/roles', { name: 'Teller' });
  expect(role.status).toBe(201);
  const invited = await call(inviter, 'POST', '/v1/merchant/invitations', {
    email: first.email,
    kind: 'staff',
    roleId: role.body.roleId,
  });
  expect(invited.status).toBe(201);
  // An agent of another business is invited here too, so that agent now works for two.
  const { agent, business } = seed();
  const asAgent = await call(inviter, 'POST', '/v1/merchant/invitations', {
    email: agent.email,
    kind: 'agent',
  });
  expect(asAgent.status).toBe(201);
  await other.close();

  await page.goto(`/accept-invitation#token=${await mailedToken(request, agent.email, 'accept-invitation')}`);
  await page.getByLabel('Your email address').fill(agent.email);
  await page.getByLabel('Your password').fill(agent.password);
  await page.getByRole('button', { name: 'Join the business' }).click();
  await expect(page.getByRole('status')).toContainText('You have joined the business');
  await page.goto('/agent');
  await page.getByLabel('Email').fill(agent.email);
  await page.getByLabel('Password').fill(agent.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: business })).toBeVisible();
  await page.getByRole('button', { name: second.business }).click();
  await expect(page.getByText(second.business, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  const token = await mailedToken(request, first.email, 'accept-invitation');
  await page.goto(`/accept-invitation#token=${token}`);
  await page.getByLabel('Your email address').fill(first.email);
  await page.getByLabel('Your password').fill(first.password);
  await page.getByRole('button', { name: 'Join the business' }).click();
  await expect(page.getByRole('status')).toContainText('You have joined the business');

  await enterSignIn(page, first);
  await expect(page).toHaveURL(/\/login\/select$/);
  // No session yet: a business page sends back to sign-in.
  const early = await page.request.get('/v1/merchant/membership');
  expect(early.status()).toBe(401);

  await expect(page.getByRole('button', { name: new RegExp(first.business) })).toBeVisible();
  const reportRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/v1/merchant/reports/')) reportRequests.push(path);
  });
  await page.getByRole('button', { name: new RegExp(second.business) }).click();
  await expect(heading(page, second.business)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Business balance sheet' })).toHaveCount(0);
  expect(reportRequests).toEqual([]);
  const report = await call(page, 'GET', '/v1/merchant/reports/balance-sheet?asOf=2026-12-15');
  expect(report).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
  await expect(page.getByRole('link', { name: 'Audit activity' })).toHaveCount(0);
  await page.goto('/audit');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('not allowed to view audit activity');
  const audit = await call(
    page,
    'GET',
    '/v1/merchant/audit-events?from=2026-12-14T00:00:00Z&to=2026-12-15T00:00:00Z',
  );
  expect(audit).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
  await expect(page.getByText(first.business)).toHaveCount(0);
});

test('every page carries the security headers', async ({ request }) => {
  const response = await request.get('/login');
  const headers = response.headers();
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['content-security-policy']).toContain("'nonce-");
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('no-referrer');
});
