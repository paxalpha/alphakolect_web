import { describe, expect, it } from 'vitest';
import { readEnv } from '../src/env';

describe('build configuration (F2)', () => {
  it('refuses to build without the API origin: there is no default', () => {
    expect(() => readEnv({})).toThrow(/API_ORIGIN is required/);
  });

  it.each(['', 'localhost:4000', 'ftp://host', 'http://host/path', 'http://host/'])('refuses %j', (value) => {
    expect(() => readEnv({ API_ORIGIN: value })).toThrow(/API_ORIGIN/);
  });

  it('accepts an origin', () => {
    expect(readEnv({ API_ORIGIN: 'http://127.0.0.1:4000' })).toEqual({ apiOrigin: 'http://127.0.0.1:4000' });
  });
});
