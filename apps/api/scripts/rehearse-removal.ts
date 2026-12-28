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
  const signed = await accessTokens.sign({
    sub: identityId,
    sid: session.session_id,
    aud: audience,
    mid: membershipId,
  });
  sessions.set(signed, session.session_id);
  return signed;
}
/** The session behind a token, to call what only this release's database has. */
const sessions = new Map<string, string>();

/** A request as the web app (cookies) or the agent's phone (bearer) makes it. */
async function ask(
  who: { web: string } | { agent: string },
  method: 'GET' | 'POST' | 'PUT',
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

  // A customer marked as still owed money (this release's database, as after a restore) has a collection waiting. Only
  // the owner may approve it; the previous API must refuse anyone else out loud, and still let the owner.
  const owed = await ask(web, 'POST', '/v1/merchant/customers', {
    branchId: branch.id,
    fullName: 'Synthetic Restored',
    phone: '+2348030000002',
    agentMembershipId: agent.id,
  });
  expectStatus('the second customer', owed, 201);
  const owedId = owed.body.customerId as string;
  expectStatus(
    'the second enrolment',
    await ask(web, 'PUT', `/v1/merchant/customers/${owedId}/enrolment`, { packageId: pkg.body.packageId }),
    200,
  );
  const waiting = await ask(phone, 'POST', '/v1/agent/collections', {
    customerId: owedId,
    amountMinor: '100000',
  });
  expectStatus('the second collection', waiting, 201);
  const repeated = await row(`SELECT customers.repeat_anonymisation($1) AS outcome`, [owedId]);
  if (repeated.outcome !== 'money_left') throw new Error(`the repeat answered ${repeated.outcome}`);

  const clerk = await row(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [`clerk-${tag}@example.test`, password],
  );
  const role = await row(
    `INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Cash desk') RETURNING id`,
    [merchantId],
  );
  await sql.query(
    `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
     VALUES ($1, $2, 'merchant.remittances.approve')`,
    [merchantId, role.id],
  );
  const staff = await row(
    `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id)
     VALUES ($1, $2, 'staff', $3) RETURNING id`,
    [merchantId, clerk.id, role.id],
  );
  await sql.query(
    `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at)
     VALUES ($1, '\\x00', 'k1', now())`,
    [clerk.id],
  );
  const desk = { web: await token(clerk.id as string, 'merchant', staff.id as string) };

  const handIn = (who: typeof web) =>
    ask(who, 'POST', '/v1/merchant/remittances', {
      agentMembershipId: agent.id,
      collectionIds: [waiting.body.collectionId as string],
      cashMinor: '100000',
    });
  const books = () =>
    row(
      `SELECT (SELECT status FROM savings.collections WHERE id = $2) AS collection,
              (SELECT count(*)::int FROM ledger.journal_entries e JOIN ledger.ledgers l ON l.id = e.ledger_id
                WHERE l.merchant_id = $1) AS entries`,
      [merchantId, waiting.body.collectionId],
    );
  const unchanged = JSON.stringify(await books());
  expectStatus('a staff approval of a marked customer’s collection', await handIn(desk), 403);
  if (JSON.stringify(await books()) !== unchanged) throw new Error('the refused approval changed the books');
  expectStatus('the owner’s approval of it', await handIn(web), 201);
  if ((await books()).collection !== 'approved') throw new Error('the owner’s approval did not approve it');
  process.stdout.write(
    'the previous API refuses a staff approval of a removed customer’s collection with 403, and the owner approves it\n',
  );

  // This release's database can undo a withdrawal and an approved collection. The previous API has no such command, but
  // must still read everything afterwards, and hand a collection entered anew in with its fee.
  const redone = await ask(web, 'POST', '/v1/merchant/customers', {
    branchId: branch.id,
    fullName: 'Synthetic Undone',
    phone: '+2348030000003',
    agentMembershipId: agent.id,
  });
  expectStatus('the third customer', redone, 201);
  const redoneId = redone.body.customerId as string;
  expectStatus(
    'the third enrolment',
    await ask(web, 'PUT', `/v1/merchant/customers/${redoneId}/enrolment`, { packageId: pkg.body.packageId }),
    200,
  );
  const collectAndHandIn = async (who: typeof web) => {
    const taken = await ask(phone, 'POST', '/v1/agent/collections', {
      customerId: redoneId,
      amountMinor: '100000',
    });
    expectStatus('a collection', taken, 201);
    const handed = await ask(who, 'POST', '/v1/merchant/remittances', {
      agentMembershipId: agent.id,
      collectionIds: [taken.body.collectionId as string],
      cashMinor: '100000',
    });
    expectStatus('its hand-in', handed, 201);
    return { collectionId: taken.body.collectionId as string, fee: handed.body.feeTotal };
  };
  const first = await collectAndHandIn(desk);
  const second = await collectAndHandIn(desk);
  const paid = await ask(web, 'POST', `/v1/merchant/customers/${redoneId}/withdrawals`, {
    wallet: 'savings',
    amountMinor: '100000',
  });
  expectStatus('the withdrawal', paid, 201);

  const claimed = async (session: string, operation: string) => {
    const key = `rehearsal-${randomBytes(8).toString('hex')}`;
    const fingerprint = randomBytes(32).toString('hex');
    await sql.query(`SELECT * FROM util.claim_idempotency($1, $2, $3, $4)`, [
      session,
      operation,
      key,
      fingerprint,
    ]);
    return [key, fingerprint] as const;
  };
  const undo = async (type: string, id: string, asker: typeof web) => {
    const session = sessions.get(asker.web)!;
    const asked = await row(
      `SELECT * FROM savings.request_reversal($1, $2, $3, $4, $5, 'Entered by mistake')`,
      [session, type, id, ...(await claimed(session, 'savings.reversal_request'))],
    );
    if (asked.outcome !== 'ok') throw new Error(`asking to undo answered ${asked.outcome}`);
    const owning = sessions.get(web.web)!;
    const done = await row(`SELECT * FROM savings.confirm_reversal($1, $2, $3, $4)`, [
      owning,
      asked.confirmation_id,
      ...(await claimed(owning, 'savings.reversal_confirm')),
    ]);
    if (done.outcome !== 'ok') throw new Error(`confirming the undoing answered ${done.outcome}`);
  };
  await undo('savings_movement', paid.body.movementId as string, web);
  await undo('savings_collection', second.collectionId, desk);
  await undo('savings_collection', first.collectionId, desk);

  const reversal = await row(
    `SELECT e.id FROM savings.collections c JOIN ledger.journal_entries e ON e.reverses_entry_id = c.confirmed_entry_id
      WHERE c.id = $1`,
    [first.collectionId],
  );
  for (const [who, path] of [
    [web, `/v1/merchant/collections?customerId=${redoneId}`],
    [web, `/v1/merchant/customers/${redoneId}/savings`],
    [web, `/v1/merchant/customers/${redoneId}/savings/movements`],
    [web, '/v1/merchant/remittances'],
    [web, `/v1/merchant/ledger/entries/${reversal.id as string}`],
    [
      web,
      `/v1/merchant/audit-events?from=${new Date(Date.now() - 86_400_000).toISOString()}&to=${new Date(Date.now() + 60_000).toISOString()}`,
    ],
    [phone, '/v1/agent/collections'],
  ] as const) {
    expectStatus(`after an undoing, GET ${path}`, await ask(who, 'GET', path), 200);
  }
  const anew = await collectAndHandIn(web);
  if ((anew.fee as { amountMinor: string }).amountMinor !== '100000')
    throw new Error('the collection entered anew paid no first-contribution fee');
  const later = await collectAndHandIn(web);
  if ((later.fee as { amountMinor: string }).amountMinor !== '0')
    throw new Error('the collection after it paid a second fee');
  const cycles = await row(
    `SELECT count(*) FILTER (WHERE voided_at IS NULL)::int AS standing,
            count(*) FILTER (WHERE voided_at IS NOT NULL)::int AS set_aside
       FROM savings.cycles WHERE customer_id = $1`,
    [redoneId],
  );
  if (cycles.standing !== 1 || cycles.set_aside !== 1)
    throw new Error(`cycles after the undoing: ${JSON.stringify(cycles)}`);
  process.stdout.write(
    'the previous API reads every record after an undoing, and the collection entered anew pays its fee\n',
  );
} finally {
  await sql.end();
  await db.close();
}
