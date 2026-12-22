const watDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' });

export function remittanceBusinessDate(timestamp: string): string {
  return watDate.format(new Date(timestamp));
}

export function cashStatementHref(accountId: string, timestamp: string): string {
  const date = remittanceBusinessDate(timestamp);
  return `/ledger/accounts/${accountId}?from=${date}&to=${date}`;
}
