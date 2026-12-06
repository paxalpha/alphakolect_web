import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const eslint = new ESLint({ cwd: root });

async function messages(code: string, file = 'apps/web/src/example.tsx') {
  const [result] = await eslint.lintText(code, { filePath: `${root}/${file}` });
  return result!.messages.map((m) => m.message).join('\n');
}

describe('the web rules of the lint configuration fire (F3)', () => {
  it.each([
    ["export const a = () => localStorage.getItem('x');", /browser storage/],
    ['export const a = () => window.sessionStorage.length;', /browser storage/],
    ["export const a = () => fetch('/x');", /generated API client/],
    ["export const a = () => Number('150000');", /never as a number/],
    ["export const a = () => parseFloat('1.5');", /never as a number/],
    ['export const a = () => <div dangerouslySetInnerHTML={{ __html: "" }} />;', /raw HTML/],
    ['export const a = () => navigator.clipboard.writeText("x");', /copy or print/],
    ['export const a = () => window.print();', /copy or print/],
    ['export const a = process.env.X;', /env\.ts/],
  ])(
    '%s',
    async (code, expected) => {
      expect(await messages(code)).toMatch(expected);
    },
    30_000,
  );

  it('lets the agent client, and no other agent file, call fetch', async () => {
    const call = "export const a = () => fetch('/x');";
    expect(await messages(call, 'apps/web/src/agent/agent-client.ts')).toBe('');
    expect(await messages(call, 'apps/web/src/agent/desk.tsx')).toMatch(/generated API client/);
  }, 30_000);

  it('leaves ordinary code alone', async () => {
    expect(await messages('export const a = 1;')).toBe('');
  }, 30_000);
});
