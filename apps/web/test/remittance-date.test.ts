import { expect, it } from 'vitest';
import { cashStatementHref, remittanceBusinessDate } from '../src/collections/remittance-date';

it.each([
  ['2026-12-15T22:59:59Z', '2026-12-15'],
  ['2026-12-15T23:00:00Z', '2026-12-16'],
])('uses one WAT business date for history and both statement boundaries (%s)', (timestamp, date) => {
  expect(remittanceBusinessDate(timestamp)).toBe(date);
  expect(cashStatementHref('cash-account', timestamp)).toBe(
    `/ledger/accounts/cash-account?from=${date}&to=${date}`,
  );
});
