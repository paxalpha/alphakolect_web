import { expect, test } from '@playwright/test';
import { call, enterRecoveryCode, enterSignIn, heading, section, signIn } from './support/browser';
import { listed } from './support/business';
import { API, mailedToken, newBusiness, person } from './support/synthetic';

type Member = {
  membershipId: string;
  email: string;
  roleId: string | null;
  branchId: string | null;
  status: string;
};

test.use({ actionTimeout: 10_000 });

test('an owner manages invitations, staff assignments and access while staff can only read', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const owner = await newBusiness(request, 'team-owner');
  const clerk = person('clerk');
  const withdrawn = person('withdrawn');
  await signIn(page, owner, owner.business);

  const makeBranch = async (name: string) => {
    const result = await call(page, 'POST', '/v1/merchant/branches', { name });
    expect(result.status).toBe(201);
    return (result.body as { branchId: string }).branchId;
  };
  const makeRole = async (name: string, permissions: string[]) => {
    const result = await call(page, 'POST', '/v1/merchant/roles', { name });
    expect(result.status).toBe(201);
    const id = (result.body as { roleId: string }).roleId;
    expect((await call(page, 'PUT', `/v1/merchant/roles/${id}/permissions`, { permissions })).status).toBe(
      200,
    );
    return id;
  };
  const firstBranchId = await makeBranch('Central office');
  const nextBranchId = await makeBranch('North office');
  const firstRoleId = await makeRole('Clerk', ['merchant.members.read', 'merchant.invitations.read']);
  const nextRoleId = await makeRole('Reviewer', ['merchant.members.read']);

  await page.getByRole('link', { name: 'Staff', exact: true }).click();
  await expect(heading(page, 'Staff management')).toBeVisible();
  const members = section(page, 'Memberships');
  const invitations = section(page, 'Invitations');
  const row = members.getByRole('row').filter({ hasText: clerk.email });
  const ownerRow = members.getByRole('row').filter({ hasText: owner.email });
  await expect(ownerRow).toContainText('Owner');
  // The owner's membership is not assigned or deactivated here; only their name can be changed.
  await expect(ownerRow.getByRole('button')).toHaveText(['Change name']);
  await expect(invitations.getByText('No open invitations.')).toBeVisible();

  const invite = async (email: string) => {
    await invitations.getByLabel('Name of the person to invite').fill('Tola Ade');
    await invitations.getByLabel('Email address of the person to invite').fill(email);
    await invitations.getByRole('combobox', { name: 'Role', exact: true }).selectOption(firstRoleId);
    await invitations.getByRole('combobox', { name: 'Branch', exact: true }).selectOption(firstBranchId);
    await invitations.getByRole('button', { name: 'Send the invitation' }).click();
    await expect(invitations.getByRole('status')).toContainText(`An invitation was emailed to ${email}`);
  };
  const withdrawnRow = invitations.getByRole('row').filter({ hasText: withdrawn.email });
  const showInvitations = invitations.getByRole('combobox', { name: 'Show invitations', exact: true });
  const withdraw = async () => {
    await expect(withdrawnRow).toContainText('Clerk');
    await expect(withdrawnRow).toContainText('Central office');
    await withdrawnRow.getByRole('button', { name: 'Withdraw invitation' }).click();
    await withdrawnRow.getByRole('button', { name: 'Confirm withdrawal' }).click();
    await expect(withdrawnRow).toHaveCount(0);
  };

  await invite(withdrawn.email);
  const withdrawalToken = await mailedToken(request, withdrawn.email, 'set-password');
  await withdraw();
  await showInvitations.selectOption('all');
  await expect(withdrawnRow).toContainText('Withdrawn');
  // Account setup may establish the identity. The withdrawn invitation must grant no business access.
  const setup = () =>
    request.post(`${API}/v1/auth/password/setup`, {
      data: { token: withdrawalToken, password: withdrawn.password },
    });
  expect((await setup()).status()).toBe(204);
  const replay = await setup();
  expect(replay.status()).toBe(400);
  expect(await replay.json()).toMatchObject({ error: { code: 'INVALID_OR_EXPIRED_TOKEN' } });

  const roster = await listed<Member>(page, '/v1/merchant/members');
  expect(roster.find((member) => member.email === withdrawn.email)).toBeUndefined();

  // With a password already set, a new invitation uses the explicit acceptance flow.
  await showInvitations.selectOption('open');
  await invite(withdrawn.email);
  const acceptanceToken = await mailedToken(request, withdrawn.email, 'accept-invitation');
  await withdraw();

  const withdrawnContext = await browser.newContext();
  try {
    const invitee = await withdrawnContext.newPage();
    await invitee.goto(`/accept-invitation#token=${acceptanceToken}`);
    await invitee.getByLabel('Your email address').fill(withdrawn.email);
    await invitee.getByLabel('Your password').fill(withdrawn.password);
    const [acceptance] = await Promise.all([
      invitee.waitForResponse(
        (response) => new URL(response.url()).pathname === '/v1/auth/invitations/accept',
      ),
      invitee.getByRole('button', { name: 'Join the business' }).click(),
    ]);
    const invalidInvitation = { error: { code: 'INVALID_INVITATION' } };
    expect(acceptance.status()).toBe(400);
    expect(await acceptance.json()).toMatchObject(invalidInvitation);
    await expect(invitee.locator('form').getByRole('alert')).toContainText(
      'This invitation cannot be accepted.',
    );
    const acceptanceReplay = await call(invitee, 'POST', '/v1/auth/invitations/accept', {
      token: acceptanceToken,
      email: withdrawn.email,
      password: withdrawn.password,
    });
    expect(acceptanceReplay.status).toBe(400);
    expect(acceptanceReplay.body).toMatchObject(invalidInvitation);

    const login = invitee.waitForResponse(
      (response) => new URL(response.url()).pathname === '/v1/auth/login',
    );
    await enterSignIn(invitee, withdrawn);
    const refused = await login;
    expect(refused.status()).toBe(401);
    expect(await refused.json()).toMatchObject({ error: { code: 'INVALID_CREDENTIALS' } });
    await expect(invitee.locator('form').getByRole('alert')).toContainText(
      'The email or password is not right.',
    );
    expect((await call(invitee, 'GET', '/v1/auth/session')).status).toBe(401);
    expect((await call(invitee, 'GET', '/v1/merchant/membership')).status).toBe(401);
    await invitee.goto('/staff');
    await expect(invitee).toHaveURL(/\/login(?:\?|$)/);
  } finally {
    await withdrawnContext.close();
  }

  await showInvitations.selectOption('all');
  await expect(withdrawnRow).toHaveCount(2);
  await expect(withdrawnRow).toContainText(['Withdrawn', 'Withdrawn']);
  const finalRoster = await listed<Member>(page, '/v1/merchant/members');
  expect(finalRoster.find((member) => member.email === withdrawn.email)).toBeUndefined();

  await invite(clerk.email);
  const clerkInvite = invitations.getByRole('row').filter({ hasText: clerk.email });
  await expect(clerkInvite).toContainText('Waiting');
  await expect(clerkInvite).toContainText('Central office');
  const joined = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, clerk.email, 'set-password'), password: clerk.password },
  });
  expect(joined.status()).toBe(204);
  await page.reload();
  await invitations.getByRole('combobox', { name: 'Show invitations', exact: true }).selectOption('all');
  await expect(clerkInvite).toContainText('Joined');
  await expect(row).toContainText('Clerk');
  await expect(row).toContainText('Central office');
  const getMember = async () =>
    (await listed<Member>(page, '/v1/merchant/members')).find((member) => member.email === clerk.email);
  expect(await getMember()).toMatchObject({ roleId: firstRoleId, branchId: firstBranchId, status: 'active' });

  const theirContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const theirs = await theirContext.newPage();
    await signIn(theirs, clerk, owner.business);
    await theirs.getByRole('link', { name: 'Staff', exact: true }).click();
    const theirMembers = section(theirs, 'Memberships');
    const theirInvitations = section(theirs, 'Invitations');
    await expect(theirMembers.getByText(clerk.email, { exact: true })).toBeVisible();
    await expect(
      theirInvitations.getByRole('combobox', { name: 'Show invitations', exact: true }),
    ).toBeVisible();
    await expect(
      theirs.getByRole('button', {
        name: /Edit assignment|Deactivate|Send the invitation|Withdraw invitation/,
      }),
    ).toHaveCount(0);
    const { membershipId } = (await getMember())!;
    expect(
      (
        await call(theirs, 'POST', `/v1/merchant/members/${membershipId}/assignment`, {
          roleId: nextRoleId,
          branchId: nextBranchId,
        })
      ).status,
    ).toBe(403);

    await row.getByRole('button', { name: 'Edit assignment' }).click();
    const editor = section(page, 'Edit staff assignment');
    await expect(editor.getByRole('combobox', { name: 'Role', exact: true })).toHaveValue(firstRoleId);
    await expect(editor.getByRole('combobox', { name: 'Branch', exact: true })).toHaveValue(firstBranchId);
    await editor.getByRole('combobox', { name: 'Role', exact: true }).selectOption(nextRoleId);
    await editor.getByRole('combobox', { name: 'Branch', exact: true }).selectOption(nextBranchId);
    await editor.getByRole('button', { name: 'Save assignment' }).click();
    await expect(row).toContainText('North office');
    expect(await getMember()).toMatchObject({ roleId: nextRoleId, branchId: nextBranchId });
    await theirs.reload();
    await expect(theirMembers.getByText(clerk.email, { exact: true })).toBeVisible();
    await expect(theirInvitations).toHaveCount(0);

    await row.getByRole('button', { name: 'Edit assignment' }).click();
    await editor.getByRole('combobox', { name: 'Branch', exact: true }).selectOption('');
    await editor.getByRole('button', { name: 'Save assignment' }).click();
    await expect(row).toContainText('All branches');
    expect(await getMember()).toMatchObject({ roleId: nextRoleId, branchId: null });

    await row.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm deactivation' }).click();
    await expect(row).toContainText('Deactivated');
    expect(await getMember()).toMatchObject({ status: 'deactivated' });
    expect((await call(theirs, 'GET', '/v1/merchant/membership')).status).toBe(401);

    await row.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm reactivation' }).click();
    await expect(row.getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
    expect(await getMember()).toMatchObject({ status: 'active', roleId: nextRoleId, branchId: null });
    expect((await call(theirs, 'GET', '/v1/merchant/membership')).status).toBe(401);
    await signIn(theirs, clerk, owner.business);
    await expect(theirs.getByRole('link', { name: 'Staff', exact: true })).toBeVisible();
    expect(
      (
        await call(page, 'PUT', `/v1/merchant/roles/${nextRoleId}/permissions`, {
          permissions: ['merchant.customers.read'],
        })
      ).status,
    ).toBe(200);
    await theirs.goto('/staff');
    const denied = theirs.getByRole('main').getByRole('alert');
    await expect(denied).toContainText('not allowed to view memberships or invitations');
    await expect(theirMembers).toHaveCount(0);
    await expect(theirInvitations).toHaveCount(0);
    await expect(theirs.getByRole('link', { name: 'Staff', exact: true })).toHaveCount(0);

    // Their own password: a wrong current one changes nothing; a change signs them out, and the new one works.
    await theirs.getByRole('link', { name: 'Password', exact: true }).click();
    const next = `${clerk.password} changed`;
    const change = async (current: string) => {
      await theirs.getByLabel('Current password').fill(current);
      await theirs.getByLabel('New password').fill(next);
      await theirs.getByLabel('Repeat the password').fill(next);
      await theirs.getByRole('button', { name: 'Change password' }).click();
    };
    await change('not the password at all');
    await expect(theirs.locator('form').getByRole('alert')).toContainText('current password is not right');
    await change(clerk.password);
    await expect(theirs.getByRole('status')).toContainText('Your password is changed.');
    expect((await call(theirs, 'GET', '/v1/auth/session')).status).toBe(401);
    await signIn(theirs, { ...clerk, password: next }, owner.business);
  } finally {
    await theirContext.close();
  }

  // An owner's new password does not replace the second factor: it is still asked for.
  const renewed = `${owner.password} changed`;
  await page.getByRole('link', { name: 'Password', exact: true }).click();
  await page.getByLabel('Current password').fill(owner.password);
  await page.getByLabel('New password').fill(renewed);
  await page.getByLabel('Repeat the password').fill(renewed);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByRole('status')).toContainText('Your password is changed.');
  await enterSignIn(page, { ...owner, password: renewed });
  await enterRecoveryCode(page, owner.factor!);
  await expect(heading(page, owner.business)).toBeVisible();
});
