import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const OUT = fileURLToPath(new URL('../walk-out/', import.meta.url));
const WIDTHS = [
  [1366, 768],
  [768, 1024],
  [390, 844],
] as const;
/** Long lists are cut here: the first screens are what a person meets. */
const TALLEST = 2600;

mkdirSync(`${OUT}text`, { recursive: true });

export const note = (file: string, line: string) => appendFileSync(`${OUT}${file}`, `${line}\n`);
export const save = (file: string, value: unknown) =>
  writeFileSync(`${OUT}${file}`, typeof value === 'string' ? value : JSON.stringify(value, null, 1));

/** Something the release must do: written to release.txt and to the run's log, where the runner looks for FAULT. */
export function check(what: string, ok: boolean, found: string) {
  const line = `${ok ? 'PASS' : 'FAULT'} ${what}: ${found}`;
  note('release.txt', line);
  console.log(line);
}

/** What the browser complained about, under the name of the screen being looked at. */
export function watch(page: Page, who: string) {
  page.on('console', (m) => {
    if (m.type() === 'error') note('console.txt', `${who} ${page.url()} ${m.text().slice(0, 300)}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/v1/'))
      note('refused.txt', `${who} ${page.url()} -> ${r.status()} ${new URL(r.url()).pathname}`);
  });
}

async function settled(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page
    .waitForFunction(() => !/(^|\n)Loading[^\n]{0,60}…/.test(document.body.innerText), null, {
      timeout: 10_000,
    })
    .catch(() => note('problems.txt', `still loading: ${page.url()}`));
  await page.waitForTimeout(150);
}

/** The screen at each width: a picture, its words, and whether anything is wider than the window. */
export async function capture(page: Page, name: string) {
  for (const [width, height] of WIDTHS) {
    await page.setViewportSize({ width, height });
    await settled(page);
    const size = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      tall: document.documentElement.scrollHeight,
      tables: [...document.querySelectorAll('table')].map((t) => ({
        needs: t.scrollWidth,
        has: t.parentElement?.clientWidth ?? 0,
        scrolls: getComputedStyle(t.parentElement as Element).overflowX,
      })),
    }));
    const wide = size.tables.filter((t) => t.needs > t.has + 1);
    if (size.page > width || wide.length)
      note('widths.txt', `${name} ${width}: page ${size.page}, wide tables ${JSON.stringify(wide)}`);
    await page.screenshot({
      path: `${OUT}${name}-${width}.png`,
      fullPage: true,
      clip: { x: 0, y: 0, width: Math.max(width, size.page), height: Math.min(size.tall, TALLEST) },
    });
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await settled(page);
  save(`text/${name}.txt`, `${page.url()}\n\n${await page.locator('body').innerText()}`);
}

/** One screen or action of the walk. A failure is noted with a picture, and the walk goes on. */
export async function step(page: Page, name: string, act: () => Promise<unknown>) {
  try {
    await act();
    await capture(page, name);
  } catch (error) {
    note('problems.txt', `${name}: ${String(error).split('\n').slice(0, 4).join(' | ')}`);
    await page.screenshot({ path: `${OUT}${name}-failed.png`, fullPage: true }).catch(() => {});
    save(
      `text/${name}-failed.txt`,
      await page
        .locator('body')
        .innerText()
        .catch(() => ''),
    );
  }
}
