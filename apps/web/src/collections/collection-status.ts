import type { Schemas } from '../api/client';

export const COLLECTION_STATUS: Record<Schemas['CollectionStatus'], string> = {
  recorded: 'Awaiting approval',
  approved: 'Approved',
  cancelled: 'Cancelled',
};
