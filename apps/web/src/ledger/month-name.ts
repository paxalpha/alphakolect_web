const named = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** 'YYYY-MM' as a month a person reads. */
export const monthName = (month: string) => named.format(new Date(`${month}-01T00:00:00Z`));
