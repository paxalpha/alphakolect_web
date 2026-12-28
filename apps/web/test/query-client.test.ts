import { MutationObserver, onlineManager, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { AppQueryClient } from '../src/api/query-client';

const KEY = ['invoices'];
const clients: AppQueryClient[] = [];

/** A shown query whose answers are given by hand, in any order. */
function shown() {
  const client = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const asked: { answer: (value: string) => void; fail: (error: Error) => void }[] = [];
  const observer = new QueryObserver<string>(client, {
    queryKey: KEY,
    queryFn: () => new Promise((answer, fail) => asked.push({ answer, fail })),
  });
  const stop = observer.subscribe(() => undefined);
  return { client, asked, observer, stop };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  onlineManager.setOnline(true);
});

describe('a change made while offline', () => {
  it('is attempted at once and fails, and is not sent later', async () => {
    const client = new AppQueryClient({ defaultOptions: { mutations: { retry: false } } });
    clients.push(client);
    let sent = 0;
    const change = new MutationObserver(client, {
      mutationFn: async () => {
        sent += 1;
        throw new Error('no connection');
      },
    });
    onlineManager.setOnline(false);
    await expect(change.mutate()).rejects.toThrow('no connection');
    expect(sent).toBe(1);
    onlineManager.setOnline(true);
    await settled();
    expect(sent).toBe(1);
  });
});

describe('a reload after a change', () => {
  it('asks again while the first load is still under way, and shows the later answer', async () => {
    const { client, asked, observer } = shown();
    expect(asked).toHaveLength(1);
    const reloaded = client.invalidateQueries({ queryKey: KEY });
    expect(asked).toHaveLength(2);
    asked[1]!.answer('after the change');
    await reloaded;
    expect(observer.getCurrentResult().data).toBe('after the change');
  });

  it('is not undone by the first answer arriving last', async () => {
    const { client, asked, observer } = shown();
    const reloaded = client.invalidateQueries({ queryKey: KEY });
    asked[1]!.answer('after the change');
    await reloaded;
    asked[0]!.answer('before the change');
    await settled();
    expect(observer.getCurrentResult().data).toBe('after the change');
  });

  it('does not show the first answer when it arrives before the second', async () => {
    const { client, asked, observer } = shown();
    const reloaded = client.invalidateQueries({ queryKey: KEY });
    asked[0]!.answer('before the change');
    await settled();
    expect(observer.getCurrentResult().isPending).toBe(true);
    expect(observer.getCurrentResult().isError).toBe(false);
    asked[1]!.answer('after the change');
    await reloaded;
    expect(observer.getCurrentResult().data).toBe('after the change');
  });

  it('says so when the second request fails', async () => {
    const { client, asked, observer } = shown();
    const reloaded = client.invalidateQueries({ queryKey: KEY });
    asked[1]!.fail(new Error('refused'));
    await reloaded;
    expect(observer.getCurrentResult().isError).toBe(true);
  });

  it('asks again as before once there is an answer', async () => {
    const { client, asked, observer } = shown();
    asked[0]!.answer('first');
    await settled();
    const reloaded = client.invalidateQueries({ queryKey: KEY });
    expect(observer.getCurrentResult().data).toBe('first');
    asked[1]!.answer('second');
    await reloaded;
    expect(observer.getCurrentResult().data).toBe('second');
  });

  it('leaves the first load of another list alone', async () => {
    const { client, asked, observer } = shown();
    await client.invalidateQueries({ queryKey: ['payments'] });
    expect(asked).toHaveLength(1);
    asked[0]!.answer('first');
    await settled();
    expect(observer.getCurrentResult().data).toBe('first');
  });

  it('leaves the first load alone when no reload was asked for', async () => {
    const { client, asked, observer } = shown();
    await client.invalidateQueries({ queryKey: KEY, refetchType: 'none' });
    expect(asked).toHaveLength(1);
    asked[0]!.answer('first');
    await settled();
    expect(observer.getCurrentResult().data).toBe('first');
  });
});

describe('what a reload leaves to the library', () => {
  it.each([{ refetchType: 'inactive' as const }, { type: 'inactive' as const }])(
    'lets a shown first load finish when only lists not shown are reloaded (%o)',
    async (only) => {
      const { client, asked, observer } = shown();
      await client.invalidateQueries({ queryKey: KEY, ...only });
      expect(asked).toHaveLength(1);
      asked[0]!.answer('first');
      await settled();
      expect(observer.getCurrentResult().data).toBe('first');
    },
  );

  it('keeps the first load when asked not to cancel a request', async () => {
    const { client, asked, observer } = shown();
    const reloaded = client.invalidateQueries({ queryKey: KEY }, { cancelRefetch: false });
    expect(asked).toHaveLength(1);
    asked[0]!.answer('first');
    await reloaded;
    expect(observer.getCurrentResult().data).toBe('first');
  });

  it('takes the answer of the last of two reloads, for both', async () => {
    const { client, asked, observer } = shown();
    const first = client.invalidateQueries({ queryKey: KEY });
    const second = client.invalidateQueries({ queryKey: KEY });
    expect(asked).toHaveLength(3);
    asked[1]!.answer('after the first change');
    await settled();
    expect(observer.getCurrentResult().isPending).toBe(true);
    asked[2]!.answer('after the second change');
    await Promise.all([first, second]);
    expect(observer.getCurrentResult().data).toBe('after the second change');
  });

  it('asks once when a first load that waits for the network is reloaded', async () => {
    onlineManager.setOnline(false);
    const { client, asked, observer } = shown();
    // As the app's provider does: a mounted client is what resumes requests when the network returns.
    client.mount();
    expect(asked).toHaveLength(0);
    await client.invalidateQueries({ queryKey: KEY });
    onlineManager.setOnline(true);
    await settled();
    expect(asked).toHaveLength(1);
    asked[0]!.answer('after the change');
    await settled();
    expect(observer.getCurrentResult().data).toBe('after the change');
    client.unmount();
  });

  it('keeps the later answer when the screen closes during the reload', async () => {
    const { client, asked, stop } = shown();
    const reloaded = client.invalidateQueries({ queryKey: KEY });
    stop();
    asked[1]!.answer('after the change');
    await reloaded;
    asked[0]!.answer('before the change');
    await settled();
    expect(asked).toHaveLength(2);
    expect(client.getQueryData(KEY)).toBe('after the change');
  });
});
