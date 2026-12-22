import { connectAs } from './db.js';

/**
 * A fixture's confirmed second factor. Since the merchant second factor (docs/mvp/MERCHANT_MFA.md) the database
 * refuses a full session of an owner or administrator without one, so a suite that is testing something else gives
 * its identity a factor, as a real user would have, instead of the rule being switched off. The stored secret is not
 * a usable one: these suites create sessions in the database and never verify a code. The rule itself is tested in
 * merchant-second-factor.test.ts.
 */
export async function giveSecondFactor(identityId: string): Promise<void> {
  const migrator = await connectAs('migrator');
  try {
    await migrator.query(
      `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at)
       VALUES ($1, decode(repeat('00', 48), 'hex'), 'test-fixture', now())
       ON CONFLICT (identity_id) DO NOTHING`,
      [identityId],
    );
  } finally {
    await migrator.end();
  }
}
