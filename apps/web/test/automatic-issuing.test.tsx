// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomaticIssuing } from '../src/platform/automatic-issuing';

let may = true;
vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => may }));

let enabled = false;
const sent: string[] = [];

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (r: Request) => {
        if (r.method === 'PUT') {
          const body = await r.text();
          sent.push(body);
          enabled = (JSON.parse(body) as { enabled: boolean }).enabled;
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify({ enabled }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

afterEach(() => {
  cleanup();
  enabled = false;
  sent.length = 0;
  may = true;
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AutomaticIssuing />
    </QueryClientProvider>,
  );

describe('automatic issuing', () => {
  it('says it is off, and switches it on and off', async () => {
    show();
    expect(await screen.findByText(/Automatic issuing is off/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn automatic issuing on' }));
    expect(await screen.findByText(/Automatic issuing is on/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Turn automatic issuing off' }));
    expect(await screen.findByText(/Automatic issuing is off/)).toBeTruthy();
    expect(sent).toEqual(['{"enabled":true}', '{"enabled":false}']);
  });

  it('offers no switch to someone who may not issue', async () => {
    may = false;
    show();
    expect(await screen.findByText(/Automatic issuing is off/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
