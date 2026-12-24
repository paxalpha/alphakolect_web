import type { Schemas } from '../api/client';

export const STATUS: Record<Schemas['InvestmentApplication']['status'], string> = {
  submitted: 'Waiting for a decision',
  approved: 'Approved (no money taken in)',
  rejected: 'Rejected',
  cancelled: 'Withdrawn',
};
