// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundWork } from '../src/platform/jobs';

vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => true }));

let answer: (path: string) => Promise<[number, unknown]>;

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const [status, body] = await answer(new URL(request.url).pathname);
        return new Response(status === 204 ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

afterEach(cleanup);

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BackgroundWork />
    </QueryClientProvider>,
  );

const task = {
  task: 'jobs.purge_terminal',
  enabled: true,
  everySeconds: 86400,
  nextRunAt: '2026-12-20T00:00:00.000Z',
  lastSuccessAt: null,
  lastOutcome: null,
  lastFailureAt: '2026-12-23T10:00:00.000Z',
  lastErrorCode: 'sql_42883',
  consecutiveFailures: 3,
  overdue: true,
};
const event = {
  id: '01a29f53-ed07-7e58-81c7-65b5ab4751a5',
  eventName: 'support.ticket_opened',
  schemaVersion: 1,
  merchantId: '01a29f53-ed07-70c6-bcab-731f18d6d1ed',
  merchantName: 'Synthetic A',
  errorCode: 'render_failed',
  attempts: 6,
  createdAt: '2026-12-23T09:00:00.000Z',
  failedAt: '2026-12-23T16:00:00.000Z',
};

describe('the background work screen', () => {
  it('says it is loading while it waits', () => {
    answer = () => new Promise(() => {});
    show();
    expect(screen.getByText('Loading the scheduled tasks…')).toBeTruthy();
    expect(screen.getByText('Loading the dead events…')).toBeTruthy();
  });

  it('shows a failing, overdue task and a dead event', async () => {
    answer = async (path) => [
      200,
      path.endsWith('/dead-events') ? { items: [event], nextCursor: null } : { items: [task] },
    ];
    show();
    expect(await screen.findByText('Failing, overdue')).toBeTruthy();
    expect(await screen.findByText(event.id)).toBeTruthy();
    expect(screen.getByText('Synthetic A')).toBeTruthy();
    expect(screen.getByText('render_failed')).toBeTruthy();
  });

  it('says when there is nothing', async () => {
    answer = async () => [200, { items: [], nextCursor: null }];
    show();
    expect(await screen.findByText('No scheduled tasks.')).toBeTruthy();
    expect(await screen.findByText('No dead events.')).toBeTruthy();
  });

  it('says when it could not read, and offers to try again', async () => {
    answer = async () => [500, { error: { code: 'INTERNAL_ERROR', message: 'x', requestId: 'req-7' } }];
    show();
    // the two sections fail on their own: wait for both, not for the first
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(2));
    expect(screen.queryByText('No dead events.')).toBeNull();
  });
});

describe('putting a dead event back', () => {
  it('sends the reason and says the event is waiting again', async () => {
    const posted: string[] = [];
    answer = async (path) => {
      if (path.endsWith('/requeue')) {
        posted.push(path);
        return [204, null];
      }
      return [200, path.endsWith('/dead-events') ? { items: [event], nextCursor: null } : { items: [task] }];
    };
    show();
    const reason = await screen.findByLabelText('Reason');
    fireEvent.change(reason, { target: { value: 'The rule is fixed' } });
    fireEvent.submit(screen.getByRole('form', { name: `Put back event ${event.id}` }));
    expect(await screen.findByText('The event is waiting to be delivered again.')).toBeTruthy();
    expect(posted).toEqual([`/v1/platform/jobs/dead-events/${event.id}/requeue`]);
  });

  it('sends an invoice notice to Billing instead', async () => {
    answer = async (path) => [
      200,
      path.endsWith('/dead-events')
        ? { items: [{ ...event, eventName: 'billing.invoice.issued' }], nextCursor: null }
        : { items: [task] },
    ];
    show();
    const link = await screen.findByRole('link', { name: 'Send the notice again from Billing' });
    expect(link.getAttribute('href')).toBe('/platform/billing');
    expect(screen.queryByRole('button', { name: 'Put back' })).toBeNull();
  });
});
