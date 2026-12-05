import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { stampClientAddress } from '../server/client-address.mjs';

const request = (headers: Record<string, string>, remoteAddress?: string) =>
  ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

describe('the address the API is told', () => {
  it('is the connection, whatever the caller claims', () => {
    const forged = request(
      {
        'x-forwarded-for': '203.0.113.7',
        'x-real-ip': '203.0.113.7',
        forwarded: 'for=203.0.113.7',
        'x-forwarded-host': 'elsewhere.test',
        'x-forwarded-proto': 'https',
        'user-agent': 'kept',
      },
      '127.0.0.2',
    );
    stampClientAddress(forged);
    expect(forged.headers).toEqual({ 'x-forwarded-for': '127.0.0.2', 'user-agent': 'kept' });
  });

  it('is nothing, rather than the claim, when the connection has no address', () => {
    const forged = request({ 'x-forwarded-for': '203.0.113.7' });
    stampClientAddress(forged);
    expect(forged.headers).toEqual({});
  });
});
