import { expect, test, type Page } from '@playwright/test';
import { API, mailedToken, newBusiness, type Person } from './support/synthetic';

async function signIn(page: Page, person: Person) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(person.email);
  await page.getByLabel('Password').fill(person.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** A change made by script in the signed-in page, with or without the CSRF header. */
async function post(page: Page, path: string, body: unknown, csrf = true) {
  return page.evaluate(
    async ([path, body, csrf]) => {
      const token = /__Secure-ak_csrf=([^;]+)/.exec(document.cookie)?.[1] ?? '';
      const response = await fetch(path as string, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': token } : {}) },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
    [path, body, csrf] as const,
  );
}

test('an owner signs in, sees only their business, keeps no token, renews and signs out', async ({
  page,
  request,
}) => {
  const owner = await newBusiness(request, 'owner');

  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);

  await signIn(page, { ...owner, password: 'not the password at all' });
  await expect(page.getByRole('alert').filter({ hasText: 'not right' })).toBeVisible();

  await signIn(page, owner);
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
  const forged = await post(page, '/v1/merchant/roles', { name: 'forged' }, false);
  expect(forged.status).toBe(403);
  expect(forged.body.error.code).toBe('CSRF_FAILED');

  // The access token is gone (as after 15 minutes): the session is renewed without asking again.
  await page.context().clearCookies({ name: '__Secure-ak_at' });
  await page.reload();
  await expect(heading(page, owner.business)).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
});

test('a person with two businesses chooses one before any session exists', async ({
  page,
  browser,
  request,
}) => {
  const first = await newBusiness(request, 'first');
  const second = await newBusiness(request, 'second');

  // The second owner invites the first as staff, in a browser of their own.
  const other = await browser.newContext();
  const inviter = await other.newPage();
  await signIn(inviter, second);
  await expect(heading(inviter, second.business)).toBeVisible();
  const role = await post(inviter, '/v1/merchant/roles', { name: 'Teller' });
  expect(role.status).toBe(201);
  const invited = await post(inviter, '/v1/merchant/invitations', {
    email: first.email,
    kind: 'staff',
    roleId: role.body.roleId,
  });
  expect(invited.status).toBe(201);
  await other.close();
  const token = await mailedToken(request, first.email, 'accept-invitation');
  const accepted = await request.post(`${API}/v1/auth/invitations/accept`, {
    data: { token, email: first.email, password: first.password },
  });
  expect(accepted.status()).toBe(204);

  await signIn(page, first);
  await expect(page).toHaveURL(/\/login\/select$/);
  // No session yet: a business page sends back to sign-in.
  const early = await page.request.get('/v1/merchant/membership');
  expect(early.status()).toBe(401);

  await expect(page.getByRole('button', { name: new RegExp(first.business) })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(second.business) }).click();
  await expect(heading(page, second.business)).toBeVisible();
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
