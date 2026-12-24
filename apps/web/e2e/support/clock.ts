import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The one place a browser test writes to its throwaway database: moving a synthetic business back in time. A billing
// date is 90 days after sign-up, which no browser test can wait for, and the product has no way to shorten a trial.

const COMPOSE = fileURLToPath(new URL('../../../../infrastructure/compose.yaml', import.meta.url));

/** Make this owner's business look as if it signed up and confirmed its email 100 days ago. */
export function endTrial(ownerEmail: string): void {
  if (!/^[a-z0-9.-]+@example\.test$/.test(ownerEmail)) throw new Error('only a synthetic address');
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      COMPOSE,
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'alphakolect',
      '-d',
      'alphakolect',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      input: `
        UPDATE identity.identities SET email_verified_at = now() - interval '100 days' WHERE email = '${ownerEmail}';
        UPDATE tenancy.merchants m SET created_at = now() - interval '100 days'
          FROM tenancy.merchant_memberships mm JOIN identity.identities i ON i.id = mm.identity_id
         WHERE mm.merchant_id = m.id AND mm.kind = 'owner' AND i.email = '${ownerEmail}';
      `,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
}
