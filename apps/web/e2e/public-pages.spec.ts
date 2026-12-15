import { expect, test } from '@playwright/test';
import { heading } from './support/browser';

const pages = [
  { link: 'AlphaKolect', path: '/', title: 'Manage daily collections and savings', preview: 'home' },
  { link: 'About', path: '/about', title: 'About AlphaKolect', preview: 'about' },
  {
    link: 'Financial institutions',
    path: '/financial',
    title: 'For financial institutions',
    preview: 'financial',
  },
  { link: 'Agents', path: '/for-agents', title: 'Daily collections for agents', preview: 'agents' },
  { link: 'Customers', path: '/for-customers', title: 'Savings records for customers', preview: 'customers' },
  { link: 'Contact', path: '/contact', title: 'Contact AlphaKolect', preview: 'contact' },
];

test('public navigation serves accessible information independently of merchant sign-in', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/v1/')) apiRequests.push(path);
  });
  await page.goto('/');
  const banner = page.getByRole('banner');
  const nav = banner.getByRole('navigation', { name: 'Public navigation' });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(heading(page, pages[0]!.title)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Register your business' })).toHaveAttribute('href', '/signup');

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const { link, path, title, preview } of pages) {
      await banner.getByRole('link', { name: link, exact: true }).click();
      await expect(page).toHaveURL(new URL(path, page.url()).href);
      await expect(heading(page, title)).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(nav).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${path} fits at ${width}px`,
      ).toBe(true);
      const layout = width === 390 ? 'phone' : 'desktop';
      await page.screenshot({
        path: testInfo.outputPath(`p13-public-${preview}-${layout}.png`),
        fullPage: true,
      });
    }
  }

  await expect(page.getByRole('link', { name: 'support@alphakolect.com' })).toHaveAttribute(
    'href',
    'mailto:support@alphakolect.com',
  );
  await expect(nav.getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/login');
  expect(apiRequests).toEqual([]);

  for (const path of ['/dashboard', '/customers', '/setup']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    await expect(nav).toHaveCount(0);
  }
});
