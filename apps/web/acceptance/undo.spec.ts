import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { call, section } from '../e2e/support/browser';
import { all, api, enter, newBusiness, type Business, type Json, type Member } from './support/business';
import { reconcile } from './support/reconcile';
import { area } from './support/record';

// Undoing an approved collection, a withdrawal and a move to target savings: one person asks, another confirms.
// A request expires after 72 hours, which no walk can wait for: packages/db/test/savings.test.ts, "an expired request
// is refused and changes nothing", proves it.

const WHY = 'Recorded for the wrong customer';
const NO_CASH = 'This corrects the books. It moves no cash.';
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

const balances = async (page: Page, customerId: string) => {
  const s = await api(page, 'GET', `/v1/merchant/customers/${customerId}/savings`);
  return {
    savings: s.savings.amountMinor as string,
    target: s.targetSavings.amountMinor as string,
  };
};

async function trialBalance(page: Page) {
  const rows = (await api(page, 'GET', `/v1/merchant/reports/trial-balance?asOf=${day()}`)).items as Json[];
  const total = (side: 'debit' | 'credit') =>
    rows.reduce((sum, row) => sum + BigInt(row[side]?.amountMinor ?? 0), 0n);
  return { debit: total('debit'), credit: total('credit') };
}

/** The customer's own savings account: its lines today and where they end. */
async function statement(page: Page, customerId: string) {
  const accounts = (await api(page, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true'))
    .items as Json[];
  const own = accounts.find((a) => a.code === '2100' && a.subject?.id === customerId)!;
  const read = await api(
    page,
    'GET',
    `/v1/merchant/ledger/accounts/${own.accountId}/statement?from=${day()}&to=${day()}&limit=100`,
  );
  return {
    accountId: own.accountId as string,
    lines: (read.items as Json[]).length,
    closing: read.closingBalance.amountMinor as string,
  };
}

async function handIns(page: Page) {
  return (await all(page, '/v1/merchant/remittances')) as Json[];
}

async function events(page: Page, name: string) {
  const from = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const to = new Date(Date.now() + 3_600_000).toISOString();
  const items = await all(page, `/v1/merchant/audit-events?from=${from}&to=${to}`);
  return items.filter((e) => e.event === name);
}

const movements = async (page: Page, customerId: string) =>
  (await api(page, 'GET', `/v1/merchant/customers/${customerId}/savings/movements`)).items as Json[];

/** A request by script, with a key of its own unless given one: the answer as it is, refusals included. */
const post = (page: Page, path: string, body?: unknown, key: string = randomUUID()) =>
  call(page, 'POST', path, body, { idempotencyKey: key });
const askCollection = (page: Page, id: string) =>
  post(page, `/v1/merchant/collections/${id}/reversal-request`, { reason: WHY });
const askMovement = (page: Page, id: string) =>
  post(page, `/v1/merchant/savings/movements/${id}/reversal-request`, { reason: WHY });
const confirm = (page: Page, of: 'collection' | 'movement', id: string) =>
  post(page, `/v1/merchant/savings/${of}-reversal-requests/${id}/confirmation`);
const answered = (r: { status: number; body: Json | null }) =>
  `${r.status} ${r.body?.error?.code ?? ''} ${r.body?.error?.message ?? ''}`.trim();

const LIST = { collection: 'Collections', movement: 'Withdrawals and moves' } as const;
const row = (page: Page, of: keyof typeof LIST, has: string) =>
  section(page, LIST[of]).getByRole('row').filter({ hasText: has });

/** Asks on the customer's page, as a person does. */
async function askOnScreen(page: Page, of: keyof typeof LIST, customerId: string, has: string) {
  await page.goto(`/customers/${customerId}`);
  const line = row(page, of, has);
  await line.getByRole('button', { name: 'Undo', exact: true }).click();
  await line.getByLabel('Why it must be undone').fill(WHY);
  await line.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(line.getByText(NO_CASH)).toBeVisible();
  await line.getByRole('button', { name: 'Ask to undo' }).click();
  return line;
}

const request = (page: Page, what: string) => page.getByRole('article', { name: `Undo ${what}` });

async function confirmOnScreen(page: Page, customerId: string, what: string) {
  await page.goto(`/customers/${customerId}`);
  const asked = request(page, what);
  await asked.getByRole('button', { name: 'Review undo' }).click();
  await expect(asked.getByText(NO_CASH)).toBeVisible();
  await asked.getByRole('button', { name: 'Confirm undo' }).click();
  await expect(page.getByRole('status').filter({ hasText: `The ${what} is undone.` })).toBeVisible();
}

const WORK = [
  'merchant.customers.read',
  'merchant.savings.read',
  'merchant.remittances.approve',
  'merchant.withdrawals.create',
];

async function signedIn(b: Business, member: Member) {
  // Staff who approve or record money must hold a second factor, as an owner does: set up at the first sign-in and
  // kept on the member for the next.
  member.owner = true;
  const page = await b.open();
  await enter(page, member, b.name);
  return page;
}

test('undo', async ({ browser, request: web, playwright }) => {
  const run = area('undo');
  const tools = { browser, request: web, playwright };
  const b = await newBusiness(tools, 'undo');
  const agent = await b.join('agent', 'Undo Agent', { kind: 'agent' });
  const roleId = await b.role('Cashier', WORK);
  const lookRole = await b.role('Looker', ['merchant.customers.read', 'merchant.savings.read']);
  const asker = await b.join('asker', 'Ada Asker', { kind: 'staff', roleId, branchId: null });
  const second = await b.join('second', 'Sola Second', { kind: 'staff', roleId, branchId: null });
  const looker = await b.join('looker', 'Lara Looker', { kind: 'staff', roleId: lookRole, branchId: null });
  const a = await signedIn(b, asker);
  const s2 = await signedIn(b, second);
  const look = await b.open();
  await enter(look, looker, b.name);

  const c = await b.customer(agent);
  const first = await b.collect(agent, c.id, '100000');
  const later = await b.collect(agent, c.id, '80000');
  const spare = await b.collect(agent, c.id, '60000');
  await b.handIn(agent, [first, later, spare], '240000');

  await run.scenario(
    {
      id: 'U-01',
      title: 'An approved collection is undone by two people',
      start: 'NGN 2,400.00 handed in on a 1% package: NGN 2,376.00 saved',
      expected: 'the NGN 800.00 collection and its NGN 8.00 fee are mirrored; the hand-in keeps its figures',
    },
    async (s) => {
      s.watch(a);
      s.watch(s2);
      const before = {
        held: await balances(b.page, c.id),
        trial: await trialBalance(b.page),
        lines: await statement(b.page, c.id),
        handIn: (await handIns(b.page))[0]!,
        events: (await events(b.page, 'savings.collection_reversed')).length,
      };
      const line = await askOnScreen(a, 'collection', c.id, 'NGN 800.00');
      await expect(line).toContainText('Waiting to be confirmed');
      const asked = request(a, 'NGN 800.00 collection');
      await expect(asked).toContainText(WHY);
      s.check(
        (await asked.getByRole('button', { name: 'Review undo' }).count()) === 0,
        'the asker is not offered to confirm',
      );
      s.check(
        (await asked.getByRole('button', { name: 'Withdraw request' }).count()) === 1,
        'the asker may withdraw',
      );
      await s.shot(a, 'asked');
      s.check((await balances(b.page, c.id)).savings === before.held.savings, 'asking moves nothing');

      await s2.goto(`/customers/${c.id}`);
      const theirs = request(s2, 'NGN 800.00 collection');
      await expect(theirs.getByRole('button', { name: 'Review undo' })).toBeVisible();
      s.check(
        (await theirs.getByRole('button', { name: 'Withdraw request' }).count()) === 0,
        'the second person is not offered to withdraw',
      );
      await confirmOnScreen(s2, c.id, 'NGN 800.00 collection');
      await expect(row(s2, 'collection', 'NGN 800.00')).toContainText('Undone');
      await s.shot(s2, 'undone');

      const after = await balances(b.page, c.id);
      s.money('customer savings', before.held.savings, after.savings);
      s.check(
        BigInt(before.held.savings) - BigInt(after.savings) === 79200n,
        `savings ${after.savings} kobo`,
      );
      const trial = await trialBalance(b.page);
      s.check(trial.debit === trial.credit, `trial balance ${trial.debit}/${trial.credit} after`);
      const lines = await statement(b.page, c.id);
      s.check(
        lines.lines > before.lines.lines && lines.closing === after.savings,
        `statement ${before.lines.lines} -> ${lines.lines} lines, closing ${lines.closing}`,
      );
      const handIn = (await handIns(b.page))[0]!;
      s.check(
        handIn.cash.amountMinor === before.handIn.cash.amountMinor &&
          handIn.collectionCount === before.handIn.collectionCount &&
          handIn.feeTotal.amountMinor === before.handIn.feeTotal.amountMinor,
        'the hand-in keeps its cash, count and fees',
      );
      s.check(
        handIn.undone?.count === 1 && handIn.undone.amount.amountMinor === '80000',
        `the hand-in says what was undone: ${JSON.stringify(handIn.undone)}`,
      );
      await b.page.goto('/remittances');
      await expect(b.page.getByText('1 undone')).toBeVisible();
      await s.shot(b.page, 'hand-in');
      const written = await events(b.page, 'savings.collection_reversed');
      s.check(
        written.length === before.events + 1 && written[0]!.summary.secondPerson === true,
        `activity record: ${written.length} event(s), ${JSON.stringify(written[0]?.summary)}`,
      );
      await b.page.goto('/audit');
      await expect(b.page.getByRole('table', { name: 'Audit history' })).toBeVisible();
      await s.shot(b.page, 'activity');
    },
  );

  for (const kind of [
    {
      id: 'U-02',
      title: 'A cash withdrawal is undone by two people',
      action: 'savings',
      confirmWords: 'Confirm withdrawal record',
      shown: 'Withdrawal from savings',
    },
    {
      id: 'U-03',
      title: 'A move to target savings is undone by two people',
      action: 'transfer',
      confirmWords: 'Confirm transfer',
      shown: 'Moved to target savings',
    },
    {
      id: 'U-03b',
      title: 'A cash withdrawal from target savings is undone by two people',
      action: 'target',
      confirmWords: 'Confirm withdrawal record',
      shown: 'Withdrawal from target savings',
    },
  ]) {
    await run.scenario(
      {
        id: kind.id,
        title: kind.title,
        start: 'the asker records it on screen, NGN 500.00',
        expected: 'the second person confirms; both wallets are as before it was recorded',
      },
      async (s) => {
        s.watch(a);
        s.watch(s2);
        // Something in target savings to pay out of.
        if (kind.action === 'target')
          await api(b.page, 'POST', `/v1/merchant/customers/${c.id}/target-transfers`, {
            amountMinor: '50000',
          });
        const before = await balances(b.page, c.id);
        await a.goto(`/customers/${c.id}`);
        await a.getByLabel('Action').selectOption(kind.action);
        await a.getByLabel('Movement amount (NGN)').fill('500');
        await a.getByRole('button', { name: 'Review movement' }).click();
        await a.getByRole('button', { name: kind.confirmWords }).click();
        await expect(row(a, 'movement', kind.shown)).toBeVisible();
        const moved = await balances(b.page, c.id);
        const line = await askOnScreen(a, 'movement', c.id, kind.shown);
        await expect(line).toContainText('Waiting to be confirmed');
        const what = 'NGN 500.00 withdrawal or move';
        const id = (await api(a, 'GET', '/v1/merchant/savings/reversal-requests')).items[0]
          .confirmationId as string;
        const own = await confirm(a, 'movement', id);
        s.check(own.status === 403, `whoever made and asked may not confirm: ${answered(own)}`);
        await confirmOnScreen(s2, c.id, what);
        await expect(row(s2, 'movement', kind.shown)).toContainText('Undone on');
        await s.shot(s2, 'undone');
        const after = await balances(b.page, c.id);
        s.money('savings', moved.savings, after.savings);
        s.money('target savings', moved.target, after.target);
        s.check(
          after.savings === before.savings && after.target === before.target,
          `savings ${after.savings}, target ${after.target}`,
        );
        const trial = await trialBalance(b.page);
        s.check(trial.debit === trial.credit, `trial balance ${trial.debit}/${trial.credit}`);
        const written = await events(b.page, 'savings.movement_reversed');
        s.check(written.length >= 1 && written[0]!.summary.secondPerson === true, 'in the activity record');
      },
    );
  }

  await run.scenario(
    {
      id: 'U-04',
      title: 'What cannot be asked or confirmed is refused and changes nothing',
      start: 'one collection undone, two standing, one not yet handed in',
      expected: 'each refusal says why; balances and trial balance do not move',
    },
    async (s) => {
      s.watch(a);
      const before = { held: await balances(b.page, c.id), trial: await trialBalance(b.page) };

      const opener = await askOnScreen(a, 'collection', c.id, 'NGN 1,000.00');
      await expect(opener.getByRole('alert')).toContainText('started its cycle');
      await s.shot(a, 'opener');

      const again = await askCollection(a, later);
      s.check(
        again.status === 409 && again.body.error.code === 'ALREADY_REVERSED',
        `undone already: ${answered(again)}`,
      );

      const waiting = await b.collect(agent, c.id, '70000');
      const early = await askCollection(a, waiting);
      s.check(early.status === 409, `not handed in: ${answered(early)}`);
      await api(b.page, 'POST', `/v1/merchant/collections/${waiting}/cancellation`, { reason: 'Test' });

      const asked = await askCollection(a, spare);
      s.check(asked.status === 201, `asked: ${answered(asked)}`);
      const twice = await askCollection(s2, spare);
      s.check(twice.body?.error?.code === 'CONFIRMATION_WAITING', `already waiting: ${answered(twice)}`);
      const id = asked.body.confirmationId as string;
      const self = await confirm(a, 'collection', id);
      s.check(self.body?.error?.code === 'SECOND_PERSON_NEEDED', `the asker confirming: ${answered(self)}`);
      const approver = await confirm(b.page, 'collection', id);
      s.check(
        approver.body?.error?.code === 'SECOND_PERSON_NEEDED',
        `whoever approved the hand-in confirming: ${answered(approver)}`,
      );

      await look.goto(`/customers/${c.id}`);
      await expect(row(look, 'collection', 'NGN 1,000.00')).toBeVisible();
      s.check(
        (await section(look, 'Collections').getByRole('button', { name: 'Undo', exact: true }).count()) === 0,
        'without the permission no Undo is offered',
      );
      const noRight = await askCollection(look, spare);
      s.check(noRight.status === 403, `without the permission: ${answered(noRight)}`);
      const noConfirm = await confirm(look, 'collection', id);
      s.check(noConfirm.status === 403, `confirming without the permission: ${answered(noConfirm)}`);

      await a.goto(`/customers/${c.id}`);
      await request(a, 'NGN 600.00 collection').getByRole('button', { name: 'Withdraw request' }).click();
      await expect(a.getByRole('status').filter({ hasText: 'The request is withdrawn.' })).toBeVisible();
      const late = await confirm(s2, 'collection', id);
      s.check(late.status === 409, `confirming a withdrawn request: ${answered(late)}`);

      // All the savings paid out, so undoing a collection would take them below zero.
      const paidOut = (await balances(b.page, c.id)).savings;
      await api(a, 'POST', `/v1/merchant/customers/${c.id}/withdrawals`, {
        wallet: 'savings',
        amountMinor: paidOut,
      });
      const short = await askCollection(a, spare);
      if (short.status === 201) {
        await s2.goto(`/customers/${c.id}`);
        const theirs = request(s2, 'NGN 600.00 collection');
        await theirs.getByRole('button', { name: 'Review undo' }).click();
        await theirs.getByRole('button', { name: 'Confirm undo' }).click();
        await expect(theirs.getByRole('alert')).toContainText('The money has moved on');
        await s.shot(s2, 'moved-on');
      } else s.check(short.status === 422, `money moved on: ${answered(short)}`);
      s.check((await balances(b.page, c.id)).savings === '0', 'the refused undo moved nothing');
      const spent = (await movements(b.page, c.id)).find(
        (m) => m.amount.amountMinor === paidOut && !m.reversedAt,
      )!;
      const back = await askMovement(a, spent.movementId);
      const done = await confirm(s2, 'movement', back.body.confirmationId);
      s.check(done.status === 200, `the withdrawal is undone first: ${answered(done)}`);

      const after = { held: await balances(b.page, c.id), trial: await trialBalance(b.page) };
      s.check(after.held.savings === before.held.savings, `savings ${after.held.savings} as before`);
      s.check(after.trial.debit === after.trial.credit, 'trial balance still equal');
    },
  );

  await run.scenario(
    {
      id: 'U-05',
      title: 'Two people at once',
      start: 'two ask for the same collection together, then two confirm it together',
      expected: 'one request and one mirror entry',
    },
    async (s) => {
      s.watch(a);
      const d = await b.customer(agent);
      const opened = await b.collect(agent, d.id, '100000');
      const target = await b.collect(agent, d.id, '50000');
      await b.handIn(agent, [opened, target], '150000');
      const before = await balances(b.page, d.id);
      await api(b.page, 'GET', '/v1/merchant/savings/reversal-requests');
      const asked = await Promise.all([askCollection(a, target), askCollection(s2, target)]);
      s.check(
        asked.filter((r) => r.status === 201).length === 1 && asked.every((r) => r.status < 500),
        `asking together: ${asked.map(answered).join(' | ')}`,
      );
      const winner = asked.findIndex((r) => r.status === 201);
      const id = asked[winner]!.body.confirmationId as string;
      // Whoever did not ask confirms, from two places at once.
      const other = winner === 0 ? s2 : a;
      const otherMember = winner === 0 ? second : asker;
      const also = await signedIn(b, otherMember);
      const done = await Promise.all([confirm(other, 'collection', id), confirm(also, 'collection', id)]);
      s.check(
        done.filter((r) => r.status === 200).length === 1 && done.every((r) => r.status < 500),
        `confirming together: ${done.map(answered).join(' | ')}`,
      );
      const after = await balances(b.page, d.id);
      s.money('customer savings', before.savings, after.savings);
      s.check(BigInt(before.savings) - BigInt(after.savings) === 49500n, `undone once: ${after.savings}`);
    },
  );

  await run.scenario(
    {
      id: 'U-06',
      title: 'The connection is lost after the server answers',
      start: 'the answer to asking, then to confirming, never arrives',
      expected: 'the screen says the outcome is unknown; retrying does it once',
    },
    async (s) => {
      s.watch(a);
      s.watch(s2);
      const d = await b.customer(agent);
      const opened = await b.collect(agent, d.id, '100000');
      const target = await b.collect(agent, d.id, '80000');
      await b.handIn(agent, [opened, target], '180000');
      const before = await balances(b.page, d.id);
      const lose = (page: Page, path: string) =>
        page.route(
          path,
          async (route) => {
            await route.fetch();
            await route.abort('connectionfailed');
          },
          { times: 1 },
        );

      await lose(a, '**/reversal-request');
      const line = await askOnScreen(a, 'collection', d.id, 'NGN 800.00');
      await expect(a.getByText('The outcome is unknown.')).toBeVisible();
      await s.shot(a, 'lost-asking');
      await a.getByRole('button', { name: 'Retry the same request' }).click();
      await expect(line).toContainText('Waiting to be confirmed');
      const waiting = (await api(a, 'GET', '/v1/merchant/savings/reversal-requests')).items as Json[];
      s.check(waiting.filter((w) => w.recordId === target).length === 1, 'one request');

      await lose(s2, '**/confirmation');
      await s2.goto(`/customers/${d.id}`);
      const theirs = request(s2, 'NGN 800.00 collection');
      await theirs.getByRole('button', { name: 'Review undo' }).click();
      await theirs.getByRole('button', { name: 'Confirm undo' }).click();
      await expect(s2.getByText('The outcome is unknown.')).toBeVisible();
      await s.shot(s2, 'lost-confirming');
      await s2.getByRole('button', { name: 'Retry the same request' }).click();
      await expect(s2.getByRole('status').filter({ hasText: 'is undone.' })).toBeVisible();
      const after = await balances(b.page, d.id);
      s.money('customer savings', before.savings, after.savings);
      s.check(BigInt(before.savings) - BigInt(after.savings) === 79200n, `undone once: ${after.savings}`);
    },
  );

  const fee = await api(b.page, 'POST', '/v1/merchant/packages', {
    name: 'Daily fixed savings',
    kind: 'fixed',
    amountMinor: '100000',
    feeRule: 'first_contribution',
  });
  const onFirst = async () => {
    const made = await b.customer(agent);
    await api(b.page, 'PUT', `/v1/merchant/customers/${made.id}/enrolment`, { packageId: fee.packageId });
    return made;
  };
  const feeOf = async (collectionId: string, customerId: string) => {
    const items = (await api(b.page, 'GET', `/v1/merchant/collections?customerId=${customerId}`))
      .items as Json[];
    return (items.find((i) => i.collectionId === collectionId)!.fee?.amountMinor ?? '0') as string;
  };

  await run.scenario(
    {
      id: 'U-07',
      title: 'The first-contribution fee after entering anew',
      start: 'a fixed NGN 1,000.00 package, two days handed in',
      expected: 'both undone, later first: the fee goes back; entered anew it is taken once',
    },
    async (s) => {
      s.watch(a);
      s.watch(s2);
      const d = await onFirst();
      const one = await b.collect(agent, d.id, '100000');
      const two = await b.collect(agent, d.id, '200000');
      await b.handIn(agent, [one, two], '300000');
      s.check((await feeOf(one, d.id)) === '100000', 'the first carried the fee');
      for (const amount of ['NGN 2,000.00', 'NGN 1,000.00']) {
        await askOnScreen(a, 'collection', d.id, amount);
        await confirmOnScreen(s2, d.id, `${amount} collection`);
      }
      s.check((await balances(b.page, d.id)).savings === '0', 'nothing held after both');
      const anew = await b.collect(agent, d.id, '100000');
      await b.handIn(agent, [anew], '100000');
      const afterAnew = (await balances(b.page, d.id)).savings;
      const next = await b.collect(agent, d.id, '100000');
      await b.handIn(agent, [next], '100000');
      const afterNext = (await balances(b.page, d.id)).savings;
      s.money('savings after entering anew, then the next', afterAnew, afterNext);
      s.check((await feeOf(anew, d.id)) === '100000', 'entered anew pays the fee');
      s.check((await feeOf(next, d.id)) === '0', 'the next pays none');
      s.check(afterAnew === '0' && afterNext === '100000', `savings ${afterAnew} then ${afterNext}`);
      await s2.goto(`/customers/${d.id}`);
      await s.shot(s2, 'anew');
    },
  );

  await run.scenario(
    {
      id: 'U-08',
      title: 'A deactivated or removed customer',
      start: 'a customer with one handed-in collection that was all fee',
      expected: 'deactivated: reactivate first; removed: nothing can be undone',
    },
    async (s) => {
      const d = await onFirst();
      const one = await b.collect(agent, d.id, '100000');
      await b.handIn(agent, [one], '100000');
      await api(b.page, 'POST', `/v1/merchant/customers/${d.id}/deactivate`);
      const off = await askCollection(a, one);
      s.check(/reactivate them first/.test(off.body?.error?.message), `deactivated: ${answered(off)}`);
      await api(b.page, 'POST', `/v1/merchant/customers/${d.id}/reactivate`);
      await api(b.page, 'POST', `/v1/merchant/customers/${d.id}/deactivate`);
      await api(b.page, 'POST', `/v1/merchant/customers/${d.id}/anonymisation`);
      const gone = await askCollection(a, one);
      s.check(/details were removed/.test(gone.body?.error?.message), `removed: ${answered(gone)}`);
      const trial = await trialBalance(b.page);
      s.check(trial.debit === trial.credit, 'trial balance still equal');
    },
  );

  const small = await newBusiness(tools, 'undo-small');
  const runner = await small.join('agent', 'Small Agent', { kind: 'agent' });
  const e = await small.customer(runner);
  const x = await small.collect(runner, e.id, '100000');
  const y = await small.collect(runner, e.id, '80000');
  const z = await small.collect(runner, e.id, '60000');
  await small.handIn(runner, [x, y], '180000');

  await run.scenario(
    {
      id: 'U-09',
      title: 'An owner with nobody else',
      start: 'a business of an owner and an agent',
      expected: 'the owner asks and confirms, is told there is no second person, and it is recorded so',
    },
    async (s) => {
      s.watch(small.page);
      await askOnScreen(small.page, 'collection', e.id, 'NGN 800.00');
      const asked = request(small.page, 'NGN 800.00 collection');
      await expect(asked).toContainText('there was no second person');
      await s.shot(small.page, 'alone');
      await confirmOnScreen(small.page, e.id, 'NGN 800.00 collection');
      const written = await events(small.page, 'savings.collection_reversed');
      s.check(written[0]?.summary.secondPerson === false, JSON.stringify(written[0]?.summary));
    },
  );

  await run.scenario(
    {
      id: 'U-10',
      title: 'The only other person approved the hand-in',
      start: 'the owner and one cashier, who approved it',
      expected: 'the owner is told the cashier asks and the owner confirms; that works',
    },
    async (s) => {
      s.watch(small.page);
      const cashierRole = await small.role('Cashier', WORK);
      const cashier = await small.join('cashier', 'Kemi Cashier', {
        kind: 'staff',
        roleId: cashierRole,
        branchId: null,
      });
      const k = await signedIn(small, cashier);
      await api(k, 'POST', '/v1/merchant/remittances', {
        agentMembershipId: runner.membershipId,
        collectionIds: [z],
        cashMinor: '60000',
      });
      const line = await askOnScreen(small.page, 'collection', e.id, 'NGN 600.00');
      await expect(line.getByRole('alert')).toContainText('Nobody could confirm this if you ask');
      s.check(true, 'the owner is told who must ask');
      await s.shot(small.page, 'ask-another');
      await askOnScreen(k, 'collection', e.id, 'NGN 600.00');
      await confirmOnScreen(small.page, e.id, 'NGN 600.00 collection');
      await expect(row(small.page, 'collection', 'NGN 600.00')).toContainText('Undone');
      const written = await events(small.page, 'savings.collection_reversed');
      s.check(
        written[0]?.summary.secondPerson === true,
        `undone by two people: ${JSON.stringify(written[0]?.summary)}`,
      );
    },
  );

  await run.scenario(
    {
      id: 'U-11',
      title: 'Another business, and the other type of route',
      start: 'a request waiting in the first business',
      expected: 'each answered as a request that does not exist, and it is still waiting',
    },
    async (s) => {
      const waiting = async () =>
        (await api(a, 'GET', '/v1/merchant/savings/reversal-requests')).items as Json[];
      if (!(await waiting()).some((w) => w.recordId === spare)) await askCollection(a, spare);
      const id = (await waiting()).find((w) => w.recordId === spare)!.confirmationId as string;
      const withdraw = (page: Page, of: 'collection' | 'movement') =>
        post(page, `/v1/merchant/savings/${of}-reversal-requests/${id}/withdrawal`);
      for (const [what, answer] of [
        ['another business asking', await askCollection(small.page, spare)],
        ['another business confirming', await confirm(small.page, 'collection', id)],
        ['another business withdrawing', await withdraw(small.page, 'collection')],
        ['confirmed as a movement', await confirm(s2, 'movement', id)],
        ['withdrawn as a movement', await withdraw(a, 'movement')],
      ] as const)
        s.check(answer.status === 404, `${what}: ${answered(answer)}`);
      s.check(
        (await waiting()).some((w) => w.confirmationId === id),
        'still waiting',
      );
      const own = await withdraw(a, 'collection');
      s.check(own.status === 200, `withdrawn by who asked: ${answered(own)}`);
    },
  );

  await reconcile(run, b, 'U-98');
  await reconcile(run, small, 'U-99');
  await small.close();
  await b.close();
  expect(run.faults()).toEqual([]);
});
