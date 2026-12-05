import { expect, type Page } from '@playwright/test';

// What a person does in the browser, and what a script inside the signed-in page could try. One place, so that a
// change to signing in is made once.

export type SignInAs = { email: string; password: string };

export const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
export const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

export async function enterSignIn(page: Page, who: SignInAs) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signIn(page: Page, who: SignInAs, business: string) {
  await enterSignIn(page, who);
  await expect(heading(page, business)).toBeVisible();
}

/** A request made by script in the signed-in page: its cookies, and the CSRF header unless left out. */
export async function call(
  page: Page,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
  { csrf = true }: { csrf?: boolean } = {},
) {
  return page.evaluate(
    async ([method, path, body, csrf]) => {
      const headers: Record<string, string> = {};
      if (body !== null) headers['Content-Type'] = 'application/json';
      const token = /__Secure-ak_csrf=([^;]+)/.exec(document.cookie)?.[1];
      if (csrf && method !== 'GET' && token) headers['X-CSRF-Token'] = token;
      const response = await fetch(path, { method, headers, body: body ?? undefined });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
    [method, path, body === undefined ? null : JSON.stringify(body), csrf] as const,
  );
}
