const dayMs = 86_400_000;
export const auditDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' });
export const auditTimestamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  dateStyle: 'medium',
  timeStyle: 'medium',
});

export function recentAuditDates(now = Date.now()) {
  return { from: auditDate.format(now - 6 * dayMs), to: auditDate.format(now) };
}

export function auditWindow(first: string, last: string) {
  const from = Date.parse(`${first}T00:00:00+01:00`);
  const until = Date.parse(`${last}T00:00:00+01:00`) + dayMs;
  const length = until - from;
  if (!(length > 0 && length <= 31 * dayMs)) return undefined;
  return { from: new Date(from).toISOString(), to: new Date(until).toISOString() };
}
