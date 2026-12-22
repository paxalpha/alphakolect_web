import { randomBytes } from 'node:crypto';
import {
  AUTH_COOKIES,
  CSRF_HEADER,
  MembershipSelected,
  MfaVerified,
  TotpEnrolled,
  TotpEnrollment,
} from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { MFA_CHALLENGE_COOKIE, SELECTION_CHALLENGE_COOKIE } from '../../src/modules/identity/cookies.js';
import { hashPassword } from '../../src/modules/identity/passwords.js';
import { newOpaqueToken } from '../../src/modules/identity/tokens.js';
import { totpCode, totpStep } from '../../src/modules/identity/totp.js';
import { LIMITS } from '../../src/modules/identity/rate-limits.js';
import { createTestApp, TEST_WEB_ORIGIN } from '../support/app.js';
import { databaseWindow, inOneWindow } from '../support/rate-limit-window.js';
import { TEST_PASSWORD, tenancyFixtures, uniqueEmail } from '../support/tenancy.js';

// The merchant second factor through the real app and database (docs/mvp/MERCHANT_MFA.md): no full session of an
// owner or administrator without it; wrong, replayed and exhausted codes; optional enrolment needs the password;
// tenant separation; agents unchanged. Synthetic data only.

const { app, auth } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner } = fx;

const clientIp = () => `10.${randomBytes(3).join('.')}`;

function base32Decode(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of text) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
}

function cookiesOf(res: request.Response): Map<string, string> {
  const header = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
  return new Map(header.map((c) => c.split(';')[0]!.split('=') as [string, string]));
}

type Jar = { access: string; csrf: string };
const jarOf = (res: request.Response): Jar => {
  const c = cookiesOf(res);
  return { access: c.get(AUTH_COOKIES.access)!, csrf: c.get(AUTH_COOKIES.csrf)! };
};

const postAs = (jar: Jar, path: string, body?: object) => {
  const req = request(app)
    .post(path)
    .set('X-Forwarded-For', clientIp())
    .set('Cookie', `${AUTH_COOKIES.access}=${jar.access}; ${AUTH_COOKIES.csrf}=${jar.csrf}`)
    .set('Origin', TEST_WEB_ORIGIN)
    .set(CSRF_HEADER, jar.csrf);
  return body ? req.send(body) : req.send();
};
const getAs = (jar: Jar, path: string) =>
  request(app).get(path).set('Cookie', `${AUTH_COOKIES.access}=${jar.access}`);
const login = (email: string) =>
  request(app)
    .post('/v1/auth/login')
    .set('X-Forwarded-For', clientIp())
    .send({ email, password: TEST_PASSWORD, audience: 'merchant' });
const verify = (challenge: string | undefined, body: object) => {
  const req = request(app).post('/v1/auth/mfa/verify').set('X-Forwarded-For', clientIp());
  if (challenge) req.set('Cookie', `${MFA_CHALLENGE_COOKIE}=${challenge}`);
  return req.send(body);
};
const wrongCode = (secret: Buffer) => {
  const near = [-1, 0, 1, 2].map((d) => totpCode(secret, totpStep() + d));
  return ['000000', '111111', '222222', '333333', '444444'].find((c) => !near.includes(c))!;
};

/** A verified owner who has never enrolled. */
async function newOwner() {
  const email = uniqueEmail('mfa-owner');
  const signup = await auth.identity.signupMerchantOwner(email, await hashPassword(TEST_PASSWORD), 'MFA Ltd');
  const token = newOpaqueToken();
  await auth.identity.issueOneTimeToken(signup.identity_id!, 'email_verification', token.hash, 3600, null);
  await auth.identity.verifyEmail(token.hash);
  return { email, identityId: signup.identity_id!, merchantId: signup.merchant_id! };
}

/** A staff member with a password and a role that holds `permissions`; no session made for them. */
async function newStaff(merchantId: string, permissions: string[], identity?: { id: string }) {
  const email = uniqueEmail('mfa-staff');
  const identityId =
    identity?.id ??
    ((
      await owner.query(
        `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
        [email, await hashPassword(TEST_PASSWORD)],
      )
    ).rows[0].id as string);
  const roleId = (
    await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      merchantId,
      `Role ${randomBytes(4).toString('hex')}`,
    ])
  ).rows[0].id as string;
  for (const p of permissions) await grant(merchantId, roleId, p);
  const membershipId = (
    await owner.query(
      `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, 'staff', $3) RETURNING id`,
      [merchantId, identityId, roleId],
    )
  ).rows[0].id as string;
  return { email, identityId, membershipId, roleId };
}

const grant = (merchantId: string, roleId: string, permission: string) =>
  owner.query(`INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`, [
    merchantId,
    roleId,
    permission,
  ]);

/** Enrol from the given session through the endpoints; returns the secret, recovery codes and the full session. */
async function enrol(jar: Jar, password?: string) {
  const begin = password
    ? await postAs(jar, '/v1/auth/mfa/totp/enrollment/password', { password })
    : await postAs(jar, '/v1/auth/mfa/totp/enrollment');
  expect(begin.status, JSON.stringify(begin.body)).toBe(200);
  expect(begin.headers['cache-control']).toBe('no-store');
  const secret = base32Decode(TotpEnrollment.parse(begin.body).secret);
  const confirm = await postAs(jar, '/v1/auth/mfa/totp/confirm', { code: totpCode(secret, totpStep()) });
  expect(confirm.status, JSON.stringify(confirm.body)).toBe(200);
  const body = TotpEnrolled.parse(confirm.body);
  return { secret, recoveryCodes: body.recoveryCodes, session: body.session, jar: jarOf(confirm) };
}

async function enrolledOwner() {
  const o = await newOwner();
  const first = await login(o.email);
  return { ...o, ...(await enrol(jarOf(first))) };
}

/** The password step of an enrolled account: a challenge cookie and no session. */
async function challenge(email: string): Promise<string> {
  const res = await login(email);
  expect(res.body).toEqual({ status: 'mfa_required' });
  expect(cookiesOf(res).has(AUTH_COOKIES.access)).toBe(false);
  expect(cookiesOf(res).has(AUTH_COOKIES.refresh)).toBe(false);
  return cookiesOf(res).get(MFA_CHALLENGE_COOKIE)!;
}

describe('an owner without a second factor', () => {
  it('gets only an enrolment session, which reaches nothing else, and a full one after enrolling', async () => {
    const o = await newOwner();
    const first = await login(o.email);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      status: 'mfa_enrollment_required',
      session: { audience: 'merchant', scope: 'mfa_enrollment', merchantId: o.merchantId },
    });
    const enrolment = jarOf(first);
    const blocked = await getAs(enrolment, '/v1/merchant/membership');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');
    expect((await getAs(enrolment, '/v1/auth/session')).body.permissions).toEqual([]);

    const done = await enrol(enrolment);
    expect(done.session).toMatchObject({ audience: 'merchant', scope: 'full', merchantId: o.merchantId });
    expect(new Set(done.recoveryCodes).size).toBe(10);
    expect((await getAs(done.jar, '/v1/merchant/membership')).status).toBe(200);
    expect((await getAs(enrolment, '/v1/auth/session')).status).toBe(401);
  });

  it('a password reset does not get past enrolment', async () => {
    const o = await newOwner();
    const reset = newOpaqueToken();
    await auth.identity.issueOneTimeToken(o.identityId, 'password_reset', reset.hash, 1800, null);
    const done = await request(app)
      .post('/v1/auth/password/reset')
      .set('X-Forwarded-For', clientIp())
      .send({ token: reset.raw, password: `${TEST_PASSWORD} again` });
    expect(done.status).toBe(204);
    const next = await request(app)
      .post('/v1/auth/login')
      .set('X-Forwarded-For', clientIp())
      .send({ email: o.email, password: `${TEST_PASSWORD} again`, audience: 'merchant' });
    expect(next.body.status).toBe('mfa_enrollment_required');
  });

  it('refreshing the enrolment session never widens it', async () => {
    const o = await newOwner();
    const first = await login(o.email);
    const jar = cookiesOf(first);
    const refreshed = await request(app)
      .post('/v1/auth/refresh')
      .set('X-Forwarded-For', clientIp())
      .set(
        'Cookie',
        `${AUTH_COOKIES.refresh}=${jar.get(AUTH_COOKIES.refresh)}; ${AUTH_COOKIES.csrf}=${jar.get(AUTH_COOKIES.csrf)}`,
      )
      .set('Origin', TEST_WEB_ORIGIN)
      .set(CSRF_HEADER, jar.get(AUTH_COOKIES.csrf)!);
    if (refreshed.status === 200) expect(refreshed.body.scope).toBe('mfa_enrollment');
    else expect(refreshed.status).toBe(401);
  });
});

describe('an enrolled merchant account', () => {
  it('cannot get a session without the code; a wrong one is refused, a right one signs in, once', async () => {
    const o = await enrolledOwner();
    const c = await challenge(o.email);
    const wrong = await verify(c, { code: wrongCode(o.secret) });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('INVALID_MFA_CODE');

    const code = totpCode(o.secret, totpStep() + 1); // enrolment used the current step
    const ok = await verify(c, { code });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(MfaVerified.parse(ok.body).session).toMatchObject({
      audience: 'merchant',
      scope: 'full',
      merchantId: o.merchantId,
    });
    expect((await getAs(jarOf(ok), '/v1/merchant/membership')).status).toBe(200);

    const replay = await verify(await challenge(o.email), { code });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('INVALID_MFA_CODE');
  });

  it('a challenge allows 5 attempts, and a recovery code works once', async () => {
    const o = await enrolledOwner();
    const c = await challenge(o.email);
    for (let i = 0; i < 5; i++) {
      expect((await verify(c, { code: wrongCode(o.secret) })).body.error.code).toBe('INVALID_MFA_CODE');
    }
    const sixth = await verify(c, { recoveryCode: o.recoveryCodes[0]! });
    expect(sixth.status).toBe(401);
    expect(sixth.body.error.code).toBe('INVALID_OR_EXPIRED_TOKEN');

    expect((await verify(await challenge(o.email), { recoveryCode: o.recoveryCodes[0]! })).status).toBe(200);
    const again = await verify(await challenge(o.email), { recoveryCode: o.recoveryCodes[0]! });
    expect(again.body.error.code).toBe('INVALID_MFA_CODE');
  });

  it('code attempts are rate limited per identity across challenges', async () => {
    const o = await enrolledOwner(); // confirming used one of the 10
    let limited: request.Response | undefined;
    for (let i = 0; i < 4 && !limited; i++) {
      const c = await challenge(o.email);
      for (let j = 0; j < 5 && !limited; j++) {
        const res = await verify(c, { code: wrongCode(o.secret) });
        if (res.status === 429) limited = res;
      }
    }
    expect(limited?.body.error.code).toBe('RATE_LIMITED');
  });

  it('a password reset keeps the factor', async () => {
    const o = await enrolledOwner();
    const reset = newOpaqueToken();
    await auth.identity.issueOneTimeToken(o.identityId, 'password_reset', reset.hash, 1800, null);
    const res = await request(app)
      .post('/v1/auth/password/reset')
      .set('X-Forwarded-For', clientIp())
      .send({ token: reset.raw, password: `${TEST_PASSWORD} again` });
    expect(res.status).toBe(204);
    expect((await getAs(o.jar, '/v1/auth/session')).status).toBe(401);
    const next = await request(app)
      .post('/v1/auth/login')
      .set('X-Forwarded-For', clientIp())
      .send({ email: o.email, password: `${TEST_PASSWORD} again`, audience: 'merchant' });
    expect(next.body).toEqual({ status: 'mfa_required' });
  });
});

describe('staff', () => {
  it('without an administrative permission sign in as before, and may enrol only with the password', async () => {
    const o = await newOwner();
    const clerk = await newStaff(o.merchantId, ['merchant.customers.read']);
    const first = await login(clerk.email);
    expect(first.body.status).toBe('authenticated');
    const jar = jarOf(first);

    const noPassword = await postAs(jar, '/v1/auth/mfa/totp/enrollment');
    expect(noPassword.status).toBe(403);
    expect(noPassword.body.error.code).toBe('PASSWORD_CONFIRMATION_REQUIRED');
    const bad = await postAs(jar, '/v1/auth/mfa/totp/enrollment/password', {
      password: 'not it, not at all',
    });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('INVALID_CREDENTIALS');

    const other = jarOf(await login(clerk.email)); // a second session, made without the factor
    const done = await enrol(jar, TEST_PASSWORD);
    expect(done.session.scope).toBe('full');
    expect((await getAs(jar, '/v1/auth/session')).status).toBe(401);
    expect((await getAs(other, '/v1/auth/session')).status).toBe(401);
    expect((await login(clerk.email)).body).toEqual({ status: 'mfa_required' });
  });

  it('password guesses at optional enrolment are rate limited per identity', async () => {
    const o = await newOwner();
    const clerk = await newStaff(o.merchantId, ['merchant.customers.read']);
    const jar = jarOf(await login(clerk.email));
    const guess = () =>
      postAs(jar, '/v1/auth/mfa/totp/enrollment/password', { password: 'not it, not at all' });
    await inOneWindow(databaseWindow(owner), LIMITS.mfa.windowSeconds, async () => {
      for (let i = 0; i < LIMITS.mfa.perIdentifier; i++) expect((await guess()).status).toBe(401);
      const limited = await guess();
      expect(limited.status).toBe(429);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
    });
  });

  it('given an administrative permission, loses a session without a factor on the next request', async () => {
    const o = await newOwner();
    const clerk = await newStaff(o.merchantId, ['merchant.customers.read']);
    const jar = jarOf(await login(clerk.email));
    expect((await getAs(jar, '/v1/merchant/membership')).status).toBe(200);
    await grant(o.merchantId, clerk.roleId, 'merchant.remittances.approve');
    expect((await getAs(jar, '/v1/merchant/membership')).status).toBe(401);
    expect((await login(clerk.email)).body.status).toBe('mfa_enrollment_required');
  });

  it('given an administrative permission, cannot renew a session made without a factor', async () => {
    const o = await newOwner();
    const clerk = await newStaff(o.merchantId, ['merchant.customers.read']);
    const first = cookiesOf(await login(clerk.email));
    await grant(o.merchantId, clerk.roleId, 'merchant.remittances.approve');
    const res = await request(app)
      .post('/v1/auth/refresh')
      .set('X-Forwarded-For', clientIp())
      .set(
        'Cookie',
        `${AUTH_COOKIES.refresh}=${first.get(AUTH_COOKIES.refresh)}; ${AUTH_COOKIES.csrf}=${first.get(AUTH_COOKIES.csrf)}`,
      )
      .set('Origin', TEST_WEB_ORIGIN)
      .set(CSRF_HEADER, first.get(AUTH_COOKIES.csrf)!);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
  });
});

describe('several businesses', () => {
  it('choosing a business challenges an enrolled account, and the code signs in to that business only', async () => {
    const a = await enrolledOwner();
    const b = await newOwner();
    const inB = await newStaff(b.merchantId, ['merchant.customers.read'], { id: a.identityId });

    const first = await login(a.email);
    expect(first.status).toBe(409);
    const selection = cookiesOf(first).get(SELECTION_CHALLENGE_COOKIE)!;
    const chosen = await request(app)
      .post('/v1/auth/login/select')
      .set('X-Forwarded-For', clientIp())
      .set('Cookie', `${SELECTION_CHALLENGE_COOKIE}=${selection}`)
      .send({ selectionId: inB.membershipId });
    expect(chosen.status).toBe(403);
    expect(chosen.body.error.code).toBe('MFA_REQUIRED');
    expect(cookiesOf(chosen).has(AUTH_COOKIES.access)).toBe(false);

    const ok = await verify(cookiesOf(chosen).get(MFA_CHALLENGE_COOKIE), {
      code: totpCode(a.secret, totpStep() + 1),
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.session).toMatchObject({ merchantId: b.merchantId, membershipId: inB.membershipId });
    expect((await getAs(jarOf(ok), '/v1/merchant/membership')).body.merchantId).not.toBe(a.merchantId);
  });

  it('choosing a business that requires a factor, without one, gives an enrolment session', async () => {
    const a = await newOwner();
    const b = await newOwner();
    await newStaff(b.merchantId, ['merchant.customers.read'], { id: a.identityId });
    const ownerOfA = (
      await owner.query(
        `SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1 AND merchant_id = $2`,
        [a.identityId, a.merchantId],
      )
    ).rows[0].id as string;
    const first = await login(a.email);
    const chosen = await request(app)
      .post('/v1/auth/login/select')
      .set('X-Forwarded-For', clientIp())
      .set('Cookie', `${SELECTION_CHALLENGE_COOKIE}=${cookiesOf(first).get(SELECTION_CHALLENGE_COOKIE)}`)
      .send({ selectionId: ownerOfA });
    expect(chosen.status).toBe(200);
    expect(MembershipSelected.parse(chosen.body).session.scope).toBe('mfa_enrollment');
  });
});

describe('other audiences', () => {
  it('agents sign in as before, without a second factor', async () => {
    const b = await fx.business();
    const agent = await fx.member(b, 'agent');
    const res = await request(app)
      .post('/v1/auth/agent/login')
      .set('X-Forwarded-For', clientIp())
      .send({ email: agent.email, password: TEST_PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('authenticated');
  });

  it('an agent token reaches no enrolment endpoint, as a bearer or as a cookie', async () => {
    const b = await fx.business();
    const agent = await fx.member(b, 'agent');
    const paths = [
      ['/v1/auth/mfa/totp/enrollment', {}],
      ['/v1/auth/mfa/totp/enrollment/password', { password: TEST_PASSWORD }],
      ['/v1/auth/mfa/totp/confirm', { code: '123456' }],
    ] as const;
    for (const [path, body] of paths) {
      const bearer = await request(app)
        .post(path)
        .set('X-Forwarded-For', clientIp())
        .set('Authorization', `Bearer ${agent.token}`)
        .send(body);
      expect(bearer.status, path).toBe(401);
      const cookie = await postAs({ access: agent.token, csrf: 'csrf-for-the-test' }, path, body);
      expect(cookie.status, path).toBe(401);
    }
  });
});
