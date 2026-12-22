import { randomBytes } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { MFA_CHALLENGE_COOKIE } from '../../src/modules/identity/cookies.js';
import type { IdentityRepository } from '../../src/modules/identity/repository.js';
import { hashRecoveryCode, newRecoveryCodes } from '../../src/modules/identity/recovery-codes.js';
import { SecretBox } from '../../src/modules/identity/secret-box.js';
import { newTotpSecret } from '../../src/modules/identity/totp.js';
import { TEST_MFA_KEY } from './app.js';

/**
 * A fixture's confirmed second factor, enrolled through the product's own path: a real secret sealed with the app's
 * test key and confirmed through the identity repository, as MfaService does, with real recovery codes. Since the
 * merchant second factor (docs/mvp/MERCHANT_MFA.md) the database refuses a full session of an owner or
 * administrator without one, so a suite testing something else gives its identity a factor, as a real user would
 * have, instead of the rule being switched off. The rule itself is tested in identity/merchant-mfa-api.test.ts.
 */
export type TestFactor = { secret: Buffer; recoveryCodes: string[] };

const factors = new Map<string, TestFactor>();

/** Enrols once per identity; a later call returns the same factor. */
export async function enrolSecondFactor(
  identity: IdentityRepository,
  identityId: string,
): Promise<TestFactor> {
  const known = factors.get(identityId);
  if (known) return known;
  const secret = newTotpSecret();
  const sealed = new SecretBox(TEST_MFA_KEY).seal(secret, identityId);
  const recoveryCodes = newRecoveryCodes();
  if (!(await identity.beginTotpEnrollment(identityId, sealed.ciphertext, sealed.kid))) {
    throw new Error('this identity enrolled outside the test helper: its factor is not known here');
  }
  // Step 0: any current code is newer, so the first sign-in is never taken for a replay.
  const hashes = recoveryCodes.map((c) => hashRecoveryCode(c)!);
  if (!(await identity.confirmTotpEnrollment(identityId, 0, hashes))) {
    throw new Error('the fixture’s factor could not be confirmed');
  }
  const factor = { secret, recoveryCodes };
  factors.set(identityId, factor);
  return factor;
}

const spent = new Map<string, number>();

/**
 * The second sign-in step over HTTP, as the web app makes it: the challenge cookie of the password step answered
 * with one of the identity's recovery codes (each works once; a TOTP code would collide with the enrolment's step).
 * Returns the answer of POST /v1/auth/mfa/verify, whose cookies are the full session.
 */
export async function completeSecondStep(
  app: Express,
  identityId: string,
  first: request.Response,
): Promise<request.Response> {
  const factor = factors.get(identityId);
  if (!factor) throw new Error('this identity has no fixture factor: enrol it first');
  if (first.body?.status !== 'mfa_required') {
    throw new Error(`the password step did not ask for the second factor: ${JSON.stringify(first.body)}`);
  }
  const challenge = ((first.headers['set-cookie'] as unknown as string[]) ?? [])
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith(`${MFA_CHALLENGE_COOKIE}=`));
  const n = spent.get(identityId) ?? 0;
  const recoveryCode = factor.recoveryCodes[n];
  if (!recoveryCode) throw new Error('the fixture’s recovery codes are used up');
  spent.set(identityId, n + 1);
  return request(app)
    .post('/v1/auth/mfa/verify')
    .set('X-Forwarded-For', `10.${randomBytes(3).join('.')}`)
    .set('Cookie', challenge!)
    .send({ recoveryCode });
}
