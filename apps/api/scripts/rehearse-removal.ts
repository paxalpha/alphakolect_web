// CI ONLY (infrastructure/server/rehearse-release.sh). Run with the files of the release before, over the database this
// release upgraded: its API is asked to remove a customer whose collection waits for approval, which this release's
// database refuses. The previous API must know the answer. Synthetic data only.
//
// The sign-ins are made as the tests make them, through the previous release's own identity code.
import { randomBytes } from 'node:crypto';
import { AUTH_COOKIES, CSRF_HEADER } from '@alphakolect/contracts';
import pg from 'pg';
import { AccessTokens } from '../src/modules/identity/access-tokens.js';
import { hashPassword } from '../src/modules/identity/passwords.js';
import { IdentityRepository } from '../src/modules/identity/repository.js';
import { newOpaqueToken } from '../src/modules/identity/tokens.js';
import { loadConfig } from '../src/platform/config.js';
import { createDb } from '../src/platform/db.js';

if (process.env.GITHUB_ACTIONS !== 'true')
  throw new Error('the rehearsal runs only in GitHub Actions, never on a machine holding records');
const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
if (!migratorUrl) throw new Error('DATABASE_MIGRATOR_URL is required');

const API = 'http://127.0.0.1:14000';
const config = loadConfig();
const db = createDb(config.databaseUrl);
const identity = new IdentityRepository(db);
const accessTokens = await AccessTokens.create(config.auth);
const sql = new pg.Client({ connectionString: migratorUrl });
await sql.connect();

const tag = randomBytes(5).toString('hex');
const row = async (text: string, values: unknown[]) => (await sql.query(text, values)).rows[0];

async function token(identityId: string, audience: 'merchant' | 'agent', membershipId: string) {
  const session = await identity.createSession({
    identityId,
    audience,
    membershipId,
    scope: 'full',
    refreshHash: newOpaqueToken().hash,
    lifetime: { idleSeconds: 86400, absoluteSeconds: 1209600 },
    ip: null,
    userAgent: null,
  });
  return accessTokens.sign({ sub: identityId, sid: session.session_id, aud: audience, mid: membershipId });
}

/** A request as the web app (cookies) or the agent's phone (bearer) makes it. */
async function ask(
  who: { web: string } | { agent: string },
  method: 'POST' | 'PUT',
  path: string,
  body?: object,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    'idempotency-key': `rehearsal-${randomBytes(8).toString('hex')}`,
  };
  if (body) headers['content-type'] = 'application/json';
  if ('web' in who) {
    headers.cookie = `${AUTH_COOKIES.access}=${who.web}; ${AUTH_COOKIES.csrf}=${tag}`;
    headers[CSRF_HEADER] = tag;
    headers.origin = config.webAppUrl;
  } else headers.authorization = `Bearer ${who.agent}`;
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function expectStatus(what: string, res: { status: number; body: unknown }, status: number) {
  if (res.status !== status)
    throw new Error(`${what}: status ${res.status}, not ${status}: ${JSON.stringify(res.body)}`);
}

try {
  const password = await hashPassword('a long enough passphrase');
  const signup = await identity.signupMerchantOwner(
    `owner-${tag}@example.test`,
    password,
    'Rehearsal Savings',
  );
  const verification = newOpaqueToken();
  await identity.issueOneTimeToken(signup.identity_id!, 'email_verification', verification.hash, 3600, null);
  await identity.verifyEmail(verification.hash);
  const merchantId = signup.merchant_id!;
  const owner = await row(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [
    signup.identity_id,
  ]);
  // An owner's full session needs a confirmed second factor; this one is never used to sign in.
  await sql.query(
    `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at)
     VALUES ($1, '\\x00', 'k1', now())`,
    [signup.identity_id],
  );
  const branch = await row(
    `INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Head office') RETURNING id`,
    [merchantId],
  );
  const person = await row(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [`agent-${tag}@example.test`, password],
  );
  const agent = await row(
    `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind) VALUES ($1, $2, 'agent') RETURNING id`,
    [merchantId, person.id],
  );
  const web = { web: await token(signup.identity_id!, 'merchant', owner.id as string) };
  const phone = { agent: await token(person.id as string, 'agent', agent.id as string) };

  const pkg = await ask(web, 'POST', '/v1/merchant/packages', {
    name: 'Daily',
    kind: 'fixed',
    amountMinor: '100000',
    feeRule: 'first_contribution',
  });
  expectStatus('the package', pkg, 201);
  const customer = await ask(web, 'POST', '/v1/merchant/customers', {
    branchId: branch.id,
    fullName: 'Synthetic Saver',
    phone: '+2348030000001',
    agentMembershipId: agent.id,
  });
  expectStatus('the customer', customer, 201);
  const customerId = customer.body.customerId as string;
  const enrolment = await ask(web, 'PUT', `/v1/merchant/customers/${customerId}/enrolment`, {
    packageId: pkg.body.packageId,
  });
  expectStatus('the enrolment', enrolment, 200);
  const collection = await ask(phone, 'POST', '/v1/agent/collections', { customerId, amountMinor: '100000' });
  expectStatus('the collection', collection, 201);

  const state = () =>
    row(
      `SELECT c.status, c.full_name, c.phone,
              (SELECT string_agg(x.status, ',') FROM savings.collections x WHERE x.customer_id = c.id) AS collections
         FROM customers.customers c WHERE c.id = $1`,
      [customerId],
    );
  const before = JSON.stringify(await state());
  const remove = () => ask(web, 'POST', `/v1/merchant/customers/${customerId}/anonymisation`);
  const refused = await remove();
  expectStatus('a removal with a waiting collection', refused, 422);
  const code = (refused.body.error as { code?: string } | undefined)?.code;
  if (code !== 'BALANCE_NOT_ZERO') throw new Error(`the refusal is ${code}, not BALANCE_NOT_ZERO`);
  if (JSON.stringify(await state()) !== before) throw new Error('the refused removal changed the customer');

  expectStatus(
    'the cancellation',
    await ask(
      web,
      'POST',
      `/v1/merchant/collections/${collection.body.collectionId as string}/cancellation`,
      {
        reason: 'Recorded by mistake',
      },
    ),
    200,
  );
  expectStatus('the removal after the cancellation', await remove(), 200);
  const after = await state();
  if (after.status !== 'anonymised') throw new Error(`the customer is ${after.status}, not removed`);
  process.stdout.write(
    'the previous API refuses a removal with a waiting collection, and removes after it\n',
  );
} finally {
  await sql.end();
  await db.close();
}
