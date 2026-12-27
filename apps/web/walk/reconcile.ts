import type { Page } from '@playwright/test';
import { all, api, type Json } from './api';
import { check, note } from './capture';

const minor = (m: Json | undefined | null) => BigInt(m?.amountMinor ?? 0);
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
const naira = (v: bigint) => `${v / 100n}.${String(v % 100n).padStart(2, '0')}`;

/** Customer balances, fees, agents' cash and the ledger must agree to the kobo; every figure is printed. */
export async function reconcile(owner: Page) {
  const print = (line: string) => {
    note('reconciliation.txt', line);
    console.log(line);
  };
  const agree = (what: string, a: bigint, b: bigint) => {
    print(`${what}: ${a} | ${b} kobo (NGN ${naira(a)} | NGN ${naira(b)})`);
    check(
      `reconciliation, ${what}`,
      a === b,
      a === b ? `${a} kobo` : `${a} against ${b}, difference ${a - b}`,
    );
  };
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
  const accounts = (await api(owner, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true'))
    .items as Json[];
  const control = (code: string) => minor(accounts.find((a) => a.code === code && !a.subject)?.balance);
  const own = (code: string, subject: string) =>
    minor(accounts.find((a) => a.code === code && a.subject?.id === subject)?.balance);

  const customers = await all(owner, '/v1/merchant/customers');
  let savings = 0n;
  let target = 0n;
  let awaiting = 0n;
  const differing: string[] = [];
  for (const c of customers) {
    const v = await api(owner, 'GET', `/v1/merchant/customers/${c.customerId}/savings`);
    savings += minor(v.savings);
    target += minor(v.targetSavings);
    awaiting += minor(v.awaitingConfirmation);
    if (
      minor(v.savings) !== own('2100', c.customerId) ||
      minor(v.targetSavings) !== own('2110', c.customerId)
    )
      differing.push(c.customerId);
  }
  check(
    'reconciliation, each customer against their own ledger accounts',
    differing.length === 0,
    `${customers.length} customers, ${differing.length} differ ${differing.slice(0, 5).join(' ')}`,
  );
  agree('customers savings | ledger 2100', savings, control('2100'));
  agree('customers target savings | ledger 2110', target, control('2110'));

  const collections = await all(owner, '/v1/merchant/collections');
  const approved = collections.filter((c) => c.status === 'approved');
  const recorded = collections.filter((c) => c.status === 'recorded');
  const remittances = await all(owner, '/v1/merchant/remittances');
  agree(
    'approved collections | cash handed in',
    sum(approved.map((c) => minor(c.amount))),
    sum(remittances.map((r) => minor(r.cash))),
  );
  agree(
    'fees on collections | fees on hand-ins',
    sum(approved.map((c) => minor(c.fee))),
    sum(remittances.map((r) => minor(r.feeTotal))),
  );
  agree(
    'fees on collections | ledger 4100 and 4110',
    sum(approved.map((c) => minor(c.fee))),
    control('4100') + control('4110'),
  );
  const held = sum(recorded.map((c) => minor(c.amount)));
  agree('cash agents still hold | ledger 1210', held, control('1210'));
  agree('collections awaiting | ledger 2190', held, control('2190'));
  agree('customers awaiting | ledger 2190', awaiting, control('2190'));
  for (const agent of new Set(recorded.map((c) => c.agentMembershipId as string)))
    agree(
      `agent ${agent} holds | their 1210 account`,
      sum(recorded.filter((c) => c.agentMembershipId === agent).map((c) => minor(c.amount))),
      own('1210', agent),
    );

  const trial = await api(owner, 'GET', `/v1/merchant/reports/trial-balance?asOf=${day}`);
  agree(
    'trial balance debits | credits',
    sum((trial.items as Json[]).map((i) => minor(i.debit))),
    sum((trial.items as Json[]).map((i) => minor(i.credit))),
  );
}
