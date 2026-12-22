import { describe, expect, it, vi } from 'vitest';
import { PlatformStaffService } from '../../src/modules/platform/staff.js';
import type { Db } from '../../src/platform/db.js';
import type { AuthContext } from '../../src/platform/http/authenticate.js';

// The grant catalogue fails closed. identity.read_platform_grant_catalogue answers 'forbidden' or rows marked 'ok';
// anything else (no rows, or an outcome this service does not know) must be an error, never a catalogue that reads as
// "there is nothing to grant". No database: the transaction is a stand-in that records whether its work was rolled back.

const auth = {
  identityId: '01900000-0000-7000-8000-000000000001',
  membershipId: '01900000-0000-7000-8000-000000000002',
  sessionId: '01900000-0000-7000-8000-000000000003',
  audience: 'platform',
} as AuthContext;
const ctx = { ip: '203.0.113.41', userAgent: 'permission-catalogue-test', requestId: 'pc-1' };

function serviceAnswering(rows: object[]) {
  const committed = vi.fn();
  const recordBestEffort = vi.fn(async () => {});
  const db = {
    async transaction<T>(work: (tx: { query: () => Promise<object[]> }) => Promise<T>): Promise<T> {
      const result = await work({ query: async () => rows });
      committed();
      return result;
    },
  } as unknown as Db;
  const service = new PlatformStaffService({
    db,
    audit: { recordBestEffort },
    mailer: { dispatch: vi.fn() },
    webAppUrl: 'http://app.test',
  });
  return { service, committed, recordBestEffort };
}

const row = (outcome: string) => ({
  outcome,
  identifier: 'platform.audit.read',
  description: 'Read platform audit history.',
});

describe('PlatformStaffService.permissionCatalogue fails closed', () => {
  it('answers the catalogue when the database says ok', async () => {
    const { service, committed } = serviceAnswering([row('ok')]);
    await expect(service.permissionCatalogue(auth, ctx)).resolves.toEqual({
      items: [{ identifier: 'platform.audit.read', description: 'Read platform audit history.' }],
    });
    expect(committed).toHaveBeenCalledOnce();
  });

  it.each([
    ['no rows at all', []],
    ['an outcome it does not know', [row('unavailable')]],
    ['one row among good ones that is not ok', [row('ok'), row('stale')]],
  ])('%s is an error, and the read is rolled back', async (_case, rows) => {
    const { service, committed } = serviceAnswering(rows);
    await expect(service.permissionCatalogue(auth, ctx)).rejects.toThrow(/permission catalogue/);
    // Rolled back: no success record is left for a read that returned nothing to the caller.
    expect(committed).not.toHaveBeenCalled();
  });

  it('a refusal is still a 403 and is recorded', async () => {
    const { service, recordBestEffort } = serviceAnswering([
      { outcome: 'forbidden', identifier: null, description: null },
    ]);
    await expect(service.permissionCatalogue(auth, ctx)).rejects.toMatchObject({ status: 403 });
    expect(recordBestEffort).toHaveBeenCalledOnce();
  });
});
