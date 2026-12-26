// The business date is Lagos's. The UTC day is a day behind it between 23:00 and 00:00 UTC.
const lagos = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' });

/** Today in Lagos as YYYY-MM-DD, or the day that many days from it. */
export const lagosDay = (offset = 0) => lagos.format(new Date(Date.now() + offset * 86_400_000));
