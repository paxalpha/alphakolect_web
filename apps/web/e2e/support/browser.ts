import { expect, type Locator, type Page } from '@playwright/test';
import { totpCode } from '../../demo/totp.mjs';

// What a person does in the browser, and what a script inside the signed-in page could try. One place, so that a
// change to signing in is made once.

export type Factor = { secret: string; recoveryCodes: string[] };

/**
 * `owner`: a business owner, who must have a second factor. `factor`: the one this person has set up; without it an
 * owner is taken through setting one up.
 */
export type SignInAs = { email: string; password: string; owner?: boolean; factor?: Factor };

export const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
export const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

/** The page as it is now, on a 360px phone: it must not scroll sideways (a wide table scrolls inside its own box). */
export async function fitsPhone(page: Page) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 800 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: page.url() })
    .toBeLessThanOrEqual(360);
  await page.setViewportSize(before);
}

export async function enterSignIn(page: Page, who: SignInAs) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const next = (page: Page) => page.getByRole('button', { name: 'Continue', exact: true });

/** The second-factor screen as a new owner meets it: the key typed into an "app", the recovery codes kept. */
export async function setUpFactor(page: Page): Promise<Factor> {
  await expect(page).toHaveURL(/\/login\/enrol$/);
  await page.getByRole('button', { name: 'Set up the second factor' }).click();
  return confirmFactor(page);
}

/** From the key on screen to the recovery codes kept: the part forced and chosen set-up share. */
export async function confirmFactor(page: Page): Promise<Factor> {
  const secret = await page.getByText('Key:').locator('code').innerText();
  await page.getByLabel('Code the app shows').fill(totpCode(secret));
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const codes = page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
  await expect(codes).toHaveCount(10);
  const recoveryCodes = await codes.allInnerTexts();
  await expect(next(page)).toBeDisabled();
  await page.getByLabel('I have saved these codes').check();
  await next(page).click();
  return { secret, recoveryCodes };
}

/** The second step with a recovery code, each of which works once. */
export async function enterRecoveryCode(page: Page, factor: Factor) {
  await offerRecoveryCode(page, factor.recoveryCodes.shift()!);
}

/** Types one recovery code at the second step, whether or not the server will take it. */
export async function offerRecoveryCode(page: Page, code: string) {
  await expect(page).toHaveURL(/\/login\/code$/);
  await expect(next(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await page.getByLabel('Recovery code', { exact: true }).fill(code);
  await next(page).click();
}

/** The second step with the code an authenticator app would show. */
export async function enterAppCode(page: Page, factor: Factor) {
  await expect(page).toHaveURL(/\/login\/code$/);
  // One step ahead: setting the factor up may have used the current one, and the server takes each only once.
  await page.getByLabel('Code from your authenticator app').fill(totpCode(factor.secret, 1));
  await next(page).click();
}

/** All the way in: the password, then whatever second step this person has. */
export async function signIn(page: Page, who: SignInAs, business: string) {
  await enterSignIn(page, who);
  if (who.factor) await enterRecoveryCode(page, who.factor);
  else if (who.owner) who.factor = await setUpFactor(page);
  await expect(heading(page, business)).toBeVisible();
}

/** A request made by script in the signed-in page: its cookies, and the CSRF header unless left out. */
export async function call(
  page: Page,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
  { csrf = true, idempotencyKey }: { csrf?: boolean; idempotencyKey?: string } = {},
) {
  return page.evaluate(
    async ([method, path, body, csrf, idempotencyKey]) => {
      const headers: Record<string, string> = {};
      if (body !== null) headers['Content-Type'] = 'application/json';
      const token = /__Secure-ak_csrf=([^;]+)/.exec(document.cookie)?.[1];
      if (csrf && method !== 'GET' && token) headers['X-CSRF-Token'] = token;
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      const response = await fetch(path, { method, headers, body: body ?? undefined });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
    [method, path, body === undefined ? null : JSON.stringify(body), csrf, idempotencyKey] as const,
  );
}

/** Read without swiping: each of these lies wholly between the left and right edges of the screen. */
export async function inSight(page: Page, ...parts: Locator[]) {
  const width = page.viewportSize()!.width;
  for (const part of parts) {
    await expect(part).toBeVisible();
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
}
