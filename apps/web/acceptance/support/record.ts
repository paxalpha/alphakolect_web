import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import type { Page } from '@playwright/test';

// Every acceptance scenario is written down the same way: what it started from, what was expected, what happened, and
// PASS or FAULT. One JSON and one table for each area of each run, with its pictures. Nothing secret is written.

const RUN = process.env.ACCEPT_RUN ?? new Date().toISOString().replace(/[:.]/g, '-');
const OUT = fileURLToPath(new URL(`../../acceptance-out/${RUN}/`, import.meta.url));

export type Start = { id: string; title: string; start: string; expected: string };
export type Money = { what: string; before: string; after: string };
export type Result = Start & {
  area: string;
  actual: string;
  result: 'PASS' | 'FAULT';
  checks: string[];
  money: Money[];
  screenshots: string[];
};

const secrets = new Set<string>();

/** Anything that signs a person in: kept out of the tables, and out of any error that is written down. */
export function secret(...values: (string | undefined)[]) {
  for (const value of values) if (value && value.length >= 6) secrets.add(value);
}

export function redact(text: string) {
  let out = text;
  for (const value of secrets) out = out.replaceAll(value, '[secret]');
  // Tokens carried in links, whether or not anything registered them.
  return out
    .replace(/token=[A-Za-z0-9._~-]+/g, 'token=[secret]')
    .replace(/Bearer [A-Za-z0-9._~-]+/g, 'Bearer [secret]');
}

export type Scenario = {
  /** One thing that must hold. A false one makes the scenario a FAULT; the scenario goes on. */
  check: (ok: boolean, what: string) => boolean;
  money: (what: string, before: string | bigint, after: string | bigint) => void;
  /** A picture of the page, with passwords, codes and keys painted over. */
  shot: (page: Page, name: string) => Promise<void>;
  /** A page to be pictured if the scenario stops part way. */
  watch: (page: Page) => void;
};

export function area(name: string) {
  const results: Result[] = [];
  mkdirSync(`${OUT}${name}`, { recursive: true });

  const write = () => {
    writeFileSync(`${OUT}${name}.json`, JSON.stringify({ run: RUN, area: name, results }, null, 1));
    const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 300);
    const rows = results.map(
      (r) =>
        `| ${r.id} | ${cell(r.title)} | ${cell(r.start)} | ${cell(r.expected)} | ${cell(r.actual)} | ${cell(
          r.money.map((m) => `${m.what}: ${m.before} → ${m.after}`).join('; ') || '—',
        )} | ${r.result} |`,
    );
    const faults = results.filter((r) => r.result === 'FAULT').length;
    writeFileSync(
      `${OUT}${name}.md`,
      `# ${name}: ${results.length - faults} PASS, ${faults} FAULT (run ${RUN})\n\n` +
        '| Id | Scenario | Starting state | Expected | Actual | Money (kobo) | Result |\n|---|---|---|---|---|---|---|\n' +
        `${rows.join('\n')}\n`,
    );
  };

  return {
    async scenario(start: Start, body: (s: Scenario) => Promise<string | void>) {
      const checks: string[] = [];
      const money: Money[] = [];
      const screenshots: string[] = [];
      const watched = new Set<Page>();
      let failed = 0;
      const shot = async (page: Page, label: string) => {
        const file = `${name}/${start.id}-${label}.png`;
        const sensitive = /\/(login|password|set-password|reset-password|accept-invitation)/.test(page.url());
        const taken = await page
          .screenshot({
            path: `${OUT}${file}`,
            fullPage: true,
            mask: [
              page.locator('input[type=password], input[autocomplete=one-time-code], code'),
              page.getByRole('list', { name: 'Recovery codes' }),
              ...(sensitive ? [page.locator('input, svg, canvas, img')] : []),
            ],
          })
          .then(() => true)
          .catch(() => false);
        if (taken) screenshots.push(file);
      };
      let actual = '';
      try {
        actual =
          (await body({
            check: (ok, what) => {
              checks.push(`${ok ? 'PASS' : 'FAULT'} ${redact(what)}`);
              if (!ok) failed += 1;
              return ok;
            },
            money: (what, before, after) =>
              money.push({ what, before: String(before), after: String(after) }),
            shot,
            watch: (page) => watched.add(page),
          })) ?? '';
      } catch (error) {
        failed += 1;
        const said = stripVTControlCharacters(String(error));
        checks.push(`FAULT stopped: ${redact(said).split('\n').slice(0, 8).join(' | ')}`);
        for (const [index, page] of [...watched].entries()) await shot(page, `stopped-${index}`);
      }
      const faults = checks.filter((c) => c.startsWith('FAULT'));
      if (checks.length === 0) failed += 1;
      const result: Result = {
        ...start,
        area: name,
        actual: redact(
          faults.length ? faults.join('; ') : actual || checks.join('; ') || 'nothing was checked',
        ),
        result: failed ? 'FAULT' : 'PASS',
        checks,
        money,
        screenshots,
      };
      results.push(result);
      write();
      process.stdout.write(
        `${result.result} ${result.id} ${result.title}: ${result.actual.slice(0, result.result === 'FAULT' ? 6000 : 400)}\n`,
      );
    },
    /** A file of the area's own beside its table, such as where each item asked for is proven. */
    file(file: string, text: string) {
      writeFileSync(`${OUT}${name}/${file}`, redact(text));
    },
    /** The faults of this area, for the test to fail on at its end. */
    faults: () => results.filter((r) => r.result === 'FAULT').map((r) => `${r.id} ${r.title}`),
  };
}
export type Area = ReturnType<typeof area>;
