import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { call, setUpFactor, signIn } from './support/browser';
import { newBusiness, person } from './support/synthetic';

// In-app notices on the built web app and API (P12): a business's owner reads and clears one; a colleague without the
// permission, another business and the platform team do not see it. No producer writes events yet, so a SYNTHETIC event
// is written and dispatched in the database, with the database's own functions, as the relay would.

const compose = fileURLToPath(new URL('../../../infrastructure/compose.yaml', import.meta.url));

function sql(statements: string) {
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      compose,
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    { input: statements, encoding: 'utf8', timeout: 60_000 },
  );
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const merchantOf = (email: string) =>
  `(SELECT mm.merchant_id FROM tenancy.merchant_memberships mm JOIN identity.identities i ON i.id = mm.identity_id
     WHERE i.email = ${quote(email)} AND mm.kind = 'owner')`;

/** A person who signs in with an existing person's password: a copy of the stored hash, never the password. */
const identityLike = (email: string, as: string) =>
  `INSERT INTO identity.identities (email, email_verified_at, password_hash)
   SELECT ${quote(email)}, now(), password_hash FROM identity.identities WHERE email = ${quote(as)}`;

/** One synthetic event, written and dispatched to the holders of a permission. `merchant` is SQL, or NULL. */
function dispatch(scope: 'tenant' | 'platform', merchant: string, permission: string, title: string) {
  const name = `harness.e2e_${scope}`;
  const notice = JSON.stringify([
    { ruleId: 'e2e', permission, type: name, title, body: 'A synthetic notice for the browser test.' },
  ]);
  sql(`
    INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
      VALUES ('${name}', 1, '${scope}', 'harness', '{}') ON CONFLICT DO NOTHING;
    SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state));
    DO $do$
    DECLARE
      v_merchant uuid := ${merchant};
      v_event uuid;
      c record;
    BEGIN
      SELECT event_id INTO v_event FROM jobs.enqueue_event('${name}', 1, v_merchant,
        'e2e:' || gen_random_uuid(), 1, 'e2e:' || gen_random_uuid(), current_date, '{}');
      FOR c IN SELECT * FROM jobs.claim_events(100, 60) LOOP
        IF c.event_id = v_event THEN
          PERFORM jobs.record_event_dispatched(c.event_id, c.lease_token, ${quote(notice)}::jsonb);
        END IF;
      END LOOP;
    END
    $do$;
  `);
}

const navigation = (page: Page, name: string) => page.getByRole('navigation', { name });
const firstNotice = async (page: Page) =>
  ((await call(page, 'GET', '/v1/notifications')).body as { items: { id: string }[] }).items[0]!.id;

test('a notice reaches the owner and nobody who should not have it', async ({ page, request, browser }) => {
  test.setTimeout(180_000);
  const a = await newBusiness(request, 'notices-a');
  const b = await newBusiness(request, 'notices-b');
  const title = `Synthetic notice ${a.business.split(' ').at(-1)}`;
  await signIn(page, a, a.business);
  await expect(
    navigation(page, 'Sections').getByRole('link', { name: 'Notifications', exact: true }),
  ).toBeVisible();

  // a colleague whose role does not include the permission the notice is for
  const colleague = { email: `colleague-${a.email}`, password: a.password };
  sql(`
    ${identityLike(colleague.email, a.email)};
    INSERT INTO tenancy.roles (merchant_id, name) VALUES (${merchantOf(a.email)}, 'Branches only');
    INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
      SELECT merchant_id, id, 'merchant.branches.read' FROM tenancy.roles
       WHERE merchant_id = ${merchantOf(a.email)} AND name = 'Branches only';
    INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id)
      SELECT r.merchant_id, i.id, 'staff', r.id FROM tenancy.roles r, identity.identities i
       WHERE r.merchant_id = ${merchantOf(a.email)} AND r.name = 'Branches only' AND i.email = ${quote(colleague.email)};
  `);
  dispatch('tenant', merchantOf(a.email), 'merchant.savings.read', title);

  await page.reload();
  await navigation(page, 'Sections').getByRole('link', { name: 'Notifications (1 unread)' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible();
  const id = await firstNotice(page);

  await page.getByRole('button', { name: 'Mark as read', exact: true }).click();
  await expect(
    navigation(page, 'Sections').getByRole('link', { name: 'Notifications', exact: true }),
  ).toBeVisible();
  await page.getByLabel('Unread only').check();
  await expect(page.getByText('No notifications.')).toBeVisible();

  // another business, and the colleague: nothing to see, and the notice's id gets them nowhere
  for (const who of [b, colleague]) {
    const context = await browser.newContext();
    const other = await context.newPage();
    await signIn(other, who, who === b ? b.business : a.business);
    await other.goto('/notifications');
    await expect(other.getByText('No notifications.')).toBeVisible();
    await expect(other.getByText(title)).toHaveCount(0);
    expect((await call(other, 'POST', `/v1/notifications/${id}/read`)).status).toBe(404);
    await context.close();
  }

  // the platform team sees platform notices, never a business's
  const admin = person('notices-admin');
  sql(`
    ${identityLike(admin.email, a.email)};
    INSERT INTO identity.platform_memberships (identity_id, role)
      SELECT id, 'super_admin' FROM identity.identities WHERE email = ${quote(admin.email)};
  `);
  const platformTitle = `Platform ${title}`;
  dispatch('platform', 'NULL', 'platform.audit.read', platformTitle);
  const context = await browser.newContext();
  const console_ = await context.newPage();
  await console_.goto('/platform/login');
  await console_.getByLabel('Email').fill(admin.email);
  await console_.getByLabel('Password').fill(a.password);
  await console_.getByRole('button', { name: 'Sign in', exact: true }).click();
  await setUpFactor(console_);
  await expect(console_).toHaveURL(/\/platform$/);
  await navigation(console_, 'Platform sections')
    .getByRole('link', { name: /^Notifications \(\d+ unread\)$/ })
    .click();
  await expect(console_.getByRole('heading', { level: 2, name: platformTitle })).toBeVisible();
  await expect(console_.getByRole('heading', { level: 2, name: title, exact: true })).toHaveCount(0);
  await console_.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(
    navigation(console_, 'Platform sections').getByRole('link', { name: 'Notifications', exact: true }),
  ).toBeVisible();
  expect((await call(console_, 'POST', `/v1/notifications/${id}/read`)).status).toBe(404);
  await context.close();
});
