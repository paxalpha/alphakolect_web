import type { Schemas } from '../api/client';

export const CUSTOMER_STATUS: Record<Schemas['CustomerStatus'], string> = {
  active: 'Active',
  deactivated: 'Deactivated',
  anonymised: 'Details removed',
};

const businessDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Lagos' });

export function formatCustomerDate(timestamp: string): string {
  return businessDate.format(new Date(timestamp));
}
