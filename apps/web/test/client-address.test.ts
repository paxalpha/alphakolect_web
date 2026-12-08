import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { parseTrustedProxies, stampClientAddress } from '../server/client-address.mjs';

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

describe('behind a reverse proxy on this server', () => {
  const trusting = parseTrustedProxies('loopback');
  const behind = (forwarded: string | undefined, connection = '127.0.0.1') =>
    request(
      {
        ...(forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }),
        'x-real-ip': '198.51.100.99',
        forwarded: 'for=198.51.100.99',
        'x-forwarded-proto': 'https',
        'user-agent': 'kept',
      },
      connection,
    );
  const told = (forwarded: string | undefined, connection?: string, trusted = trusting) => {
    const seen = behind(forwarded, connection);
    stampClientAddress(seen, trusted);
    return seen.headers;
  };

  it('is the address the proxy reports, with every other forwarding header still dropped', () => {
    expect(told('203.0.113.7')).toEqual({ 'x-forwarded-for': '203.0.113.7', 'user-agent': 'kept' });
  });

  it('is the nearest one that is not a proxy, so a caller cannot choose it by writing its own first', () => {
    expect(told('198.51.100.1, 203.0.113.7')['x-forwarded-for']).toBe('203.0.113.7');
    expect(told('198.51.100.1, 203.0.113.7, 127.0.0.1')['x-forwarded-for']).toBe('203.0.113.7');
  });

  it('is the connection when the proxy said nothing usable', () => {
    for (const claim of [undefined, '', 'unknown', '203.0.113.7, not-an-address', '127.0.0.1'])
      expect(told(claim)['x-forwarded-for']).toBe('127.0.0.1');
  });

  it('is read as one address in either spelling of IPv6 loopback and IPv4-in-IPv6', () => {
    expect(told('2001:db8::7', '::1')['x-forwarded-for']).toBe('2001:db8::7');
    expect(told('203.0.113.7', '::ffff:127.0.0.1')['x-forwarded-for']).toBe('203.0.113.7');
    expect(told('::ffff:203.0.113.7')['x-forwarded-for']).toBe('203.0.113.7');
  });

  it('is believed from no one else: another connection is itself the caller', () => {
    expect(told('203.0.113.7', '127.0.0.2', parseTrustedProxies('127.0.0.1'))['x-forwarded-for']).toBe(
      '127.0.0.2',
    );
    expect(told('203.0.113.7', '192.0.2.5')['x-forwarded-for']).toBe('192.0.2.5');
  });

  it('is believed from a listed address too, and from no one when nothing is set', () => {
    expect(told('203.0.113.7', '192.0.2.5', parseTrustedProxies('192.0.2.5'))['x-forwarded-for']).toBe(
      '203.0.113.7',
    );
    expect(told('203.0.113.7', '127.0.0.1', parseTrustedProxies(undefined))['x-forwarded-for']).toBe(
      '127.0.0.1',
    );
    expect(told('203.0.113.7', '127.0.0.1', parseTrustedProxies(''))['x-forwarded-for']).toBe('127.0.0.1');
  });

  it('reads several header lines as one list', () => {
    const seen = request(
      { 'x-forwarded-for': ['198.51.100.1', '203.0.113.7'] as unknown as string },
      '127.0.0.1',
    );
    stampClientAddress(seen, trusting);
    expect(seen.headers['x-forwarded-for']).toBe('203.0.113.7');
  });

  it('refuses a setting it cannot read, rather than trusting by accident', () => {
    for (const bad of ['10.0.0.0/8', 'nginx', '*', 'true', 'loopback, everyone'])
      expect(() => parseTrustedProxies(bad)).toThrow(/WEB_TRUSTED_PROXIES/);
  });
});
